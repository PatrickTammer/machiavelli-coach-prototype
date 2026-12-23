import { parseBuffer } from 'music-metadata';
import { webmDuration } from '../lib/webm-duration.js';
import { mp4Duration } from '../lib/mp4-duration.js';
import { supabaseConnection, quotaReservationBody, quotaSecretConfigured } from '../lib/supabase-api.js';
import { audioFormat, MAX_RECORDING_MS, MAX_VOICE_BYTES } from '../lib/voice-formats.js';

const MODEL = 'whisper-large-v3-turbo';

function reply(status, data, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function readAudio(request, mimeType) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_VOICE_BYTES) {
        await reader.cancel();
        throw new RangeError('Recording exceeds its size limit.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return size ? new Blob(chunks, { type: mimeType }) : null;
}

// Check RIFF chunk boundaries independently of the metadata parser. PCM audio
// has a deterministic frame count, even when a fact chunk claims otherwise.
function inspectWave(bytes) {
  if (bytes.length < 12 || bytes.readUInt32LE(4) !== bytes.length - 8) return null;
  let formatOffset = null, formatSize = 0, dataSize = null, factSamples = null;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return null;
    const name = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > bytes.length) return null;
    if (name === 'fmt ') {
      if (formatOffset !== null || size < 16) return null;
      formatOffset = start;
      formatSize = size;
    } else if (name === 'data') {
      if (dataSize !== null || formatOffset === null || !size) return null;
      dataSize = size;
    } else if (name === 'fact') {
      if (factSamples !== null || size < 4) return null;
      factSamples = bytes.readUInt32LE(start);
    }
    offset = next;
  }
  if (formatOffset === null || dataSize === null) return null;
  let codec = bytes.readUInt16LE(formatOffset);
  if (codec === 0xfffe) {
    // WAVE_FORMAT_EXTENSIBLE carries the real format code in its subtype GUID.
    if (formatSize < 40 || bytes.readUInt16LE(formatOffset + 16) < 22) return null;
    const suffix = bytes.subarray(formatOffset + 28, formatOffset + 40);
    if (suffix.equals(Buffer.from('00001000800000aa00389b71', 'hex'))) codec = bytes.readUInt32LE(formatOffset + 24);
  }
  if (codec !== 1 && codec !== 3) return { duration: null };
  const channels = bytes.readUInt16LE(formatOffset + 2);
  const sampleRate = bytes.readUInt32LE(formatOffset + 4);
  const byteRate = bytes.readUInt32LE(formatOffset + 8);
  const blockAlign = bytes.readUInt16LE(formatOffset + 12);
  const bitDepth = bytes.readUInt16LE(formatOffset + 14);
  if (!channels || !sampleRate || !blockAlign || !bitDepth || bitDepth % 8
    || blockAlign !== channels * bitDepth / 8 || byteRate !== sampleRate * blockAlign || dataSize % blockAlign) return null;
  const frames = dataSize / blockAlign;
  if (factSamples !== null && factSamples !== frames) return null;
  return { duration: frames / sampleRate };
}

async function validateAudio(audio, format) {
  const bytes = Buffer.from(await audio.arrayBuffer());
  const header = bytes.toString('ascii', 0, 12);
  const signatures = {
    webm: bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
    mp4: header.slice(4, 8) === 'ftyp',
    m4a: header.slice(4, 8) === 'ftyp',
    ogg: header.startsWith('OggS'),
    wav: header.startsWith('RIFF') && header.slice(8, 12) === 'WAVE',
    mp3: header.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  };
  if (!signatures[format.extension]) return 415;
  const wave = format.extension === 'wav' ? inspectWave(bytes) : { duration: null };
  if (!wave) return 415;
  let metadata;
  try { metadata = await parseBuffer(bytes, undefined, { duration: true, skipCovers: true }); }
  catch { return 415; }
  const details = metadata.format;
  const webm = format.extension === 'webm' ? webmDuration(bytes, details.trackInfo || []) : null;
  if (format.extension === 'webm' && webm === null) return 415;
  const isMp4 = ['mp4', 'm4a'].includes(format.extension);
  const mp4 = isMp4 ? mp4Duration(bytes) : null;
  if (isMp4 && !mp4) return 415;
  const durations = [wave.duration, webm, mp4?.encoded, mp4?.timeline, details.duration, details.containerDuration, ...(details.trackInfo || []).map(track => track.duration)]
    .filter(value => Number.isFinite(value) && value > 0);
  if (!details.hasAudio || details.hasVideo || !durations.length) return 415;
  // Allow half a second for MediaRecorder encoder padding and timer jitter.
  if (Math.max(...durations) > MAX_RECORDING_MS / 1000 + 0.5) return 413;
  if (mp4 && !mp4.consistent) return 415;
  if (webm !== null && Number.isFinite(details.containerDuration) && Math.abs(webm - details.containerDuration) > 0.5) return 415;
  return 200;
}

export function createTranscribeHandler({ fetchImpl = fetch, env = process.env } = {}) {
  return async function transcribe(request) {
    if (request.method !== 'POST') return reply(405, { error: 'Use POST to transcribe audio.' }, { Allow: 'POST' });
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return reply(403, { error: 'Record from the beta app.' });
    const token = request.headers.get('authorization');
    if (!token?.match(/^Bearer [^\s]+$/i) || token.length > 8192) return reply(401, { error: 'Please sign in to use voice input.' });
    const format = audioFormat(request.headers.get('content-type') || '');
    if (!format) return reply(415, { error: 'This recording format is unsupported. Try another browser.' });
    if (Number(request.headers.get('content-length')) > MAX_VOICE_BYTES) return reply(413, { error: 'Recording is too large. Try a shorter recording.' });
    if (!env.GROQ_API_KEY || !quotaSecretConfigured(env)) return reply(503, { error: 'Voice input is being set up. Please try again soon.' });

    const { url, headers } = supabaseConnection(env, token);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(40_000)]);
    try {
      const auth = await fetchImpl(`${url}/auth/v1/user`, { headers, signal });
      if (auth.status === 401 || auth.status === 403) return reply(401, { error: 'Your session expired. Please sign in again.' });
      if (!auth.ok) return reply(503, { error: 'Sign-in could not be checked. Please try again.' });
      const user = await auth.json();
      if (!user.id || user.is_anonymous) return reply(401, { error: 'Please sign in to use voice input.' });

      let audio;
      try { audio = await readAudio(request, format.mimeType); }
      catch (error) {
        if (error instanceof RangeError) return reply(413, { error: 'Recording is too large. Try a shorter recording.' });
        throw error;
      }
      if (!audio) return reply(400, { error: 'No audio was received. Try recording again.' });
      const validation = await validateAudio(audio, format);
      if (validation === 415) return reply(415, { error: 'This recording is invalid or its duration could not be checked. Try recording again.' });
      if (validation === 413) return reply(413, { error: 'Recording exceeds 60 seconds. Try a shorter recording.' });

      const quota = await fetchImpl(`${url}/rest/v1/rpc/reserve_voice_request`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: quotaReservationBody(env), signal
      });
      if (!quota.ok) {
        const problem = await quota.json().catch(() => ({}));
        if (problem.code === 'P0001' && /^VOICE_(DAILY|HOURLY|MINUTE)_LIMIT$/.test(problem.message)) {
          const daily = problem.message === 'VOICE_DAILY_LIMIT';
          const hourly = problem.message === 'VOICE_HOURLY_LIMIT';
          return reply(429, { error: daily ? 'The daily voice input allowance is used up. You can still type a message.'
            : 'Voice input is busy. Try again later or type a message.' }, { 'Retry-After': daily ? '86400' : hourly ? '3600' : '60' });
        }
        return reply(503, { error: 'Voice input is being set up. Please try again soon.' });
      }

      const form = new FormData();
      form.append('file', audio, `recording.${format.extension}`);
      form.append('model', MODEL);
      form.append('response_format', 'json');
      const upstream = await fetchImpl('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` }, body: form, signal
      });
      if (upstream.status === 429) return reply(429, { error: 'The free voice allowance has been reached. You can still type a message.' }, { 'Retry-After': '60' });
      if (upstream.status === 401 || upstream.status === 403) return reply(503, { error: 'Voice input is being set up. Please try again soon.' });
      if (!upstream.ok) return reply(502, { error: 'The recording could not be transcribed. Please try again.' });
      const result = await upstream.json();
      const text = typeof result.text === 'string' ? result.text.trim() : '';
      if (!text || text.length > 10_000) return reply(422, { error: 'No usable speech was transcribed. Try a shorter recording.' });
      return reply(200, { text });
    } catch {
      return reply(503, { error: 'Voice input could not connect. Please try again.' });
    }
  };
}

export default { fetch: createTranscribeHandler() };
