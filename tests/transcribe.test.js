import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTranscribeHandler } from '../api/transcribe.js';
import { MAX_VOICE_BYTES } from '../lib/voice-formats.js';

const key = 'test-only-provider-secret';
const env = { GROQ_API_KEY: key, MACHIAVELLI_QUOTA_SECRET: 'a'.repeat(64), SUPABASE_URL: 'https://supabase.example', SUPABASE_ANON_KEY: 'public-test-key' };

const recordings = { webm: readFileSync(new URL('./fixtures/tone.webm', import.meta.url)),
  mp4: readFileSync(new URL('./fixtures/tone.mp4', import.meta.url)) };
function wav(seconds, factSamples = null) {
  const samples = Math.round(seconds * 8000);
  const dataOffset = factSamples === null ? 36 : 48;
  const audio = Buffer.alloc(dataOffset + 8 + samples * 2);
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
  if (factSamples !== null) {
    audio.write('fact', 36); audio.writeUInt32LE(4, 40); audio.writeUInt32LE(factSamples, 44);
  }
  audio.write('data', dataOffset); audio.writeUInt32LE(samples * 2, dataOffset + 4);
  return audio;
}
recordings.wav = wav(1);

function request({ audio = recordings.webm, headers = {}, method = 'POST' } = {}) {
  return new Request('https://beta.example/api/transcribe', {
    method, headers: { Origin: 'https://beta.example', Authorization: 'Bearer user-jwt', 'Content-Type': 'audio/webm;codecs=opus', ...headers },
    ...(method === 'POST' ? { body: audio } : {})
  });
}

function provider({ auth = 200, anonymous = false, quota = 204, quotaError = {}, status = 200, text = '  Please help me prepare for a conversation.  ' } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'account-id', is_anonymous: anonymous }, { status: auth });
    if (url.endsWith('/rpc/reserve_voice_request')) return new Response(quota === 204 ? null : JSON.stringify(quotaError), { status: quota });
    return Response.json(status === 200 ? { text } : { error: key }, { status });
  };
  return { calls, handle: createTranscribeHandler({ env, fetchImpl }) };
}

test('rejects unsupported requests before contacting authentication or Groq', async () => {
  const { calls, handle } = provider();
  assert.equal((await handle(request({ method: 'GET' }))).status, 405);
  assert.equal((await handle(request({ headers: { Origin: 'https://other.example' } }))).status, 403);
  assert.equal((await handle(request({ headers: { Authorization: '' } }))).status, 401);
  assert.equal((await handle(request({ headers: { 'Content-Type': 'text/plain' } }))).status, 415);
  assert.equal((await handle(request({ headers: { 'Content-Length': String(MAX_VOICE_BYTES + 1) } }))).status, 413);
  assert.equal(calls.length, 0);
});

test('requires a verified non-anonymous user and reserves only voice quota', async () => {
  for (const setup of [{ auth: 401 }, { anonymous: true }]) {
    const { calls, handle } = provider(setup);
    assert.equal((await handle(request())).status, 401);
    assert.equal(calls.length, 1);
  }
  for (const message of ['VOICE_DAILY_LIMIT', 'VOICE_HOURLY_LIMIT', 'VOICE_MINUTE_LIMIT']) {
    const { calls, handle } = provider({ quota: 400, quotaError: { code: 'P0001', message } });
    assert.equal((await handle(request())).status, 429);
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /reserve_voice_request$/);
  }
  const { calls, handle } = provider({ quota: 404 });
  assert.equal((await handle(request())).status, 503);
  assert.equal(calls.length, 2);
});

test('rejects empty and oversized audio even without a content-length header', async () => {
  const { calls, handle } = provider();
  assert.equal((await handle(request({ audio: new Uint8Array() }))).status, 400);
  assert.equal((await handle(request({ audio: new Uint8Array(MAX_VOICE_BYTES + 1) }))).status, 413);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.url.endsWith('/auth/v1/user')));
});

test('uploads audio formats used by mobile and desktop with the fixed model and server key', async () => {
  for (const [contentType, extension] of [['audio/webm;codecs=opus', 'webm'], ['audio/mp4;codecs=mp4a.40.2', 'mp4'], ['audio/wav', 'wav']]) {
    const { calls, handle } = provider();
    const response = await handle(request({ audio: recordings[extension], headers: { 'Content-Type': contentType } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { text: 'Please help me prepare for a conversation.' });
    assert.equal(calls[1].headers.Authorization, 'Bearer user-jwt');
    const upstream = calls[2];
    assert.equal(upstream.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.deepEqual(upstream.headers, { Authorization: `Bearer ${key}` });
    assert.equal(upstream.body.get('model'), 'whisper-large-v3-turbo');
    const file = upstream.body.get('file');
    assert.equal(file.name, `recording.${extension}`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), recordings[extension]);
    assert.deepEqual(JSON.parse(calls[1].body), {p_server_token: env.MACHIAVELLI_QUOTA_SECRET});
  }
});

test('provider failures and invalid responses return useful errors without exposing credentials', async () => {
  for (const [status, expected] of [[429, 429], [401, 503], [403, 503], [500, 502]]) {
    const { handle } = provider({ status });
    const response = await handle(request());
    assert.equal(response.status, expected);
    assert.equal((await response.text()).includes(key), false);
  }
  const { handle } = provider({ text: ' ' });
  assert.equal((await handle(request())).status, 422);
});

test('rejects invalid, mislabeled and over-duration audio before quota or provider', async () => {
  const { calls, handle } = provider();
  assert.equal((await handle(request({ audio: new TextEncoder().encode('not audio'), headers: { 'Content-Type': 'audio/wav' } }))).status, 415);
  assert.equal((await handle(request({ audio: recordings.webm, headers: { 'Content-Type': 'audio/mp4' } }))).status, 415);
  assert.equal((await handle(request({ audio: wav(90), headers: { 'Content-Type': 'audio/wav' } }))).status, 413);
  assert.ok(calls.every(call => call.url.endsWith('/auth/v1/user')));
});

test('independent PCM duration checks reject fact-chunk spoofing or inconsistent frame metadata', async () => {
  const { calls, handle } = provider();
  const headers = { 'Content-Type': 'audio/wav' };
  const spoofed = wav(90, 8000);
  assert.equal((await handle(request({audio:spoofed,headers}))).status,415);
  assert.equal((await handle(request({audio:wav(90,720000),headers}))).status,413);
  const badBlockAlign = wav(1);
  badBlockAlign.writeUInt16LE(4,32);
  const badByteRate = wav(1);
  badByteRate.writeUInt32LE(32000,28);
  const badDataLength = wav(1);
  badDataLength.writeUInt32LE(100000,40);
  for(const audio of [badBlockAlign,badByteRate,badDataLength,wav(1).subarray(0,-2)]) {
    assert.equal((await handle(request({audio,headers}))).status,415);
  }
  assert.ok(calls.every(call=>call.url.endsWith('/auth/v1/user')));
  assert.equal((await handle(request({audio:wav(1,8000),headers}))).status,200);
});

// The Chrome fixture contains one finite cluster of genuine Opus packets at
// timestamp zero. Repeat that cluster, preserving packet bytes and offsets.
function repeatedWebm(declaredMs, clusterCount, advanceTimestamps = true) {
  const original = recordings.webm;
  const start = original.indexOf(Buffer.from('1f43b6750100000000000d4d','hex'));
  assert.ok(start > 0);
  const end = start + 12 + 0xd4d;
  const prefix = Buffer.from(original.subarray(0,start));
  const duration = prefix.indexOf(Buffer.from('448984','hex')) + 3;
  prefix.writeFloatBE(declaredMs, duration);
  const clusters = Array.from({length:clusterCount},(_, index) => {
    const body = Buffer.from(original.subarray(start + 12,end));
    assert.deepEqual(body.subarray(0,3), Buffer.from('e78100','hex'));
    const time = Buffer.from('e78400000000','hex');
    time.writeUInt32BE(advanceTimestamps ? index * 360 : 0,2);
    const payload = Buffer.concat([time,body.subarray(3)]);
    const head = Buffer.from('1f43b6750100000000000000','hex');
    head.writeUIntBE(payload.length,6,6);
    return Buffer.concat([head,payload]);
  });
  const data = Buffer.concat([prefix,...clusters]);
  data.writeUIntBE(data.length-48,42,6);
  return data;
}

test('WebM packet duration and cluster timeline are checked independently of declared duration', async () => {
  const {calls,handle} = provider();
  for (const audio of [repeatedWebm(90000,250), repeatedWebm(360,250), repeatedWebm(360,250,false)]) {
    assert.equal((await handle(request({audio}))).status,413);
  }
  assert.ok(calls.every(call=>call.url.endsWith('/auth/v1/user')));
  const streaming = Buffer.from(recordings.webm);
  // Unknown-size segment is emitted by MediaRecorder without finalized headers.
  streaming.fill(0xff,41,48); streaming[40] = 0x01;
  assert.equal((await handle(request({audio:streaming}))).status,200);
  const clusterOffset = streaming.indexOf(Buffer.from('1f43b6750100000000000d4d','hex'));
  streaming.fill(0xff,clusterOffset+5,clusterOffset+12);
  streaming[clusterOffset+4] = 0x01;
  const durationOffset = streaming.indexOf(Buffer.from('448984','hex'));
  // Replace the duration with an identically sized Void element.
  Buffer.from('ec850000000000','hex').copy(streaming,durationOffset);
  assert.equal((await handle(request({audio:streaming}))).status,200);
  assert.equal((await handle(request({audio:repeatedWebm(360,10)}))).status,415);
  assert.equal((await handle(request({audio:repeatedWebm(720,2)}))).status,200);
});

function mp4Boxes(start, end, bytes) {
  const boxes=[];
  for(let position=start;position<end;){const size=bytes.readUInt32BE(position);boxes.push({type:bytes.toString('ascii',position+4,position+8),start:position,data:position+8,end:position+size});position+=size;}
  return boxes;
}
function mp4Box(type, content) {
  const header=Buffer.alloc(8);header.writeUInt32BE(8+content.length);header.write(type,4);return Buffer.concat([header,content]);
}
function uints(...values) {const result=Buffer.alloc(values.length*4);values.forEach((value,index)=>result.writeUInt32BE(value,index*4));return result;}
function mp4FixtureParts() {
  const bytes=recordings.mp4, top=mp4Boxes(0,bytes.length,bytes), moof=top.find(box=>box.type==='moof');
  const traf=mp4Boxes(moof.data,moof.end,bytes).find(box=>box.type==='traf');
  const parts=mp4Boxes(traf.data,traf.end,bytes), run=parts.find(box=>box.type==='trun');
  const count=bytes.readUInt32BE(run.data+4), samples=Array.from({length:count},(_,i)=>({duration:bytes.readUInt32BE(run.data+12+i*8),size:bytes.readUInt32BE(run.data+16+i*8)}));
  return {bytes,top,moof,parts,run,samples};
}
function repeatedMp4(count, durationsConsistent) {
  const {bytes,moof,parts,run,samples}=mp4FixtureParts();
  const duration=samples.reduce((sum,sample)=>sum+sample.duration,0);
  const tfdt=parts.find(box=>box.type==='tfdt');
  const mfhd=mp4Boxes(moof.data,moof.end,bytes).find(box=>box.type==='mfhd');
  const fragments=Array.from({length:count},(_,index)=>{
    const fragment=Buffer.from(bytes.subarray(moof.start));
    fragment.writeUInt32BE(index+1,mfhd.data+4-moof.start);
    fragment.writeBigUInt64BE(BigInt(index*(durationsConsistent?duration:samples.length)),tfdt.data+4-moof.start);
    if(!durationsConsistent) for(let i=0;i<samples.length;i++) fragment.writeUInt32BE(1,run.data+12+i*8-moof.start);
    return fragment;
  });
  return Buffer.concat([bytes.subarray(0,moof.start),...fragments]);
}
function conventionalMp4() {
  const {bytes,top,samples}=mp4FixtureParts();
  const ftyp=top.find(box=>box.type==='ftyp'), moov=top.find(box=>box.type==='moov'), mdat=top.find(box=>box.type==='mdat');
  function rebuild(box,offset) {
    if (box.type==='mvex') return Buffer.alloc(0);
    if (['moov','trak','mdia','minf','stbl'].includes(box.type)) return mp4Box(box.type,Buffer.concat(mp4Boxes(box.data,box.end,bytes).map(child=>rebuild(child,offset))));
    if (box.type==='stts') return mp4Box('stts',uints(0,samples.length,...samples.flatMap(sample=>[1,sample.duration])));
    if (box.type==='stsc') return mp4Box('stsc',uints(0,1,1,samples.length,1));
    if (box.type==='stsz') return mp4Box('stsz',uints(0,0,samples.length,...samples.map(sample=>sample.size)));
    if (box.type==='stco') return mp4Box('stco',uints(0,1,offset));
    return bytes.subarray(box.start,box.end);
  }
  const prefix=bytes.subarray(ftyp.start,ftyp.end), movie=rebuild(moov,0);
  return Buffer.concat([prefix,rebuild(moov,prefix.length+movie.length+8),bytes.subarray(mdat.start,mdat.end)]);
}

test('MP4 verifies AAC access unit counts against sample timing and media bounds',async()=>{
  const {calls,handle}=provider();
  const headers={'Content-Type':'audio/mp4'};
  for(const audio of [repeatedMp4(250,true),repeatedMp4(250,false)]) assert.equal((await handle(request({audio,headers}))).status,413);
  assert.equal((await handle(request({audio:repeatedMp4(10,false),headers}))).status,415);
  assert.ok(calls.every(call=>call.url.endsWith('/auth/v1/user')));
  for(const audio of [recordings.mp4,repeatedMp4(2,true),conventionalMp4()]) assert.equal((await handle(request({audio,headers}))).status,200);
  assert.equal((await handle(request({audio:conventionalMp4(),headers:{'Content-Type':'audio/x-m4a'}}))).status,200);
});
