import { groqEvents } from '../lib/groq-stream.js';
import { COACHING_PROMPT } from '../lib/coaching-prompt.js';
import { retrieveKnowledge, knowledgeContext, validatedAnswer } from '../lib/knowledge.js';

const PUBLIC_SUPABASE_URL = 'https://xejtafyxfplzunuqolvz.supabase.co';
const PUBLIC_SUPABASE_KEY = 'sb_publishable_2YTRK9fux_7_rG8k32x-zw_QK_3dP8l';
const MODEL = 'openai/gpt-oss-20b';
const MAX_BODY_BYTES = 40000;

function failure(status, message, headers = {}) {
  return Response.json({ error: message }, {
    status, headers: { 'Cache-Control': 'no-store', ...headers }
  });
}

async function readMessages(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw Object.assign(new Error('Send a JSON chat request.'), { status: 415 });
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    throw Object.assign(new Error('The conversation is too long. Start a new chat.'), { status: 413 });
  }
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing messages');
  let size = 0, text = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw Object.assign(new Error('The conversation is too long. Start a new chat.'), { status: 413 });
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  const { messages } = JSON.parse(text);
  if (!Array.isArray(messages) || !messages.length || messages.length > 11 || messages.length % 2 !== 1) {
    throw new Error('Invalid conversation');
  }
  let length = 0;
  const clean = messages.map((message, index) => {
    const role = index % 2 === 0 ? 'user' : 'assistant';
    if (!message || message.role !== role || typeof message.content !== 'string' ||
        !message.content.trim() || message.content.length > (role === 'user' ? 2000 : 8000)) {
      throw new Error('Invalid message');
    }
    length += message.content.length;
    return { role, content: message.content.trim() };
  });
  if (length > 8000) throw new Error('Conversation exceeds context limit');
  return clean;
}

export function createChatHandler({ fetchImpl = fetch, env = process.env } = {}) {
  return async function chat(request) {
    if (request.method !== 'POST') return failure(405, 'Use POST to send a message.', { Allow: 'POST' });
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return failure(403, 'Send messages from the beta app.');
    const token = request.headers.get('authorization');
    if (!token?.match(/^Bearer [^\s]+$/i) || token.length > 8192) return failure(401, 'Please sign in to chat with Velli.');
    let messages;
    try { messages = await readMessages(request); }
    catch (error) { return failure(error.status || 400, error.status ? error.message : 'Please send a shorter message or start a new chat.'); }
    if (!env.GROQ_API_KEY) return failure(503, 'Velli is being set up. Please try again soon.');

    const url = (env.SUPABASE_URL || PUBLIC_SUPABASE_URL).replace(/\/$/, '');
    const headers = { apikey: env.SUPABASE_ANON_KEY || PUBLIC_SUPABASE_KEY, Authorization: token };
    const aborter = new AbortController();
    const signal = AbortSignal.any([request.signal, aborter.signal, AbortSignal.timeout(45000)]);
    let upstream, sources;
    try {
      const auth = await fetchImpl(`${url}/auth/v1/user`, { headers, signal });
      if (auth.status === 401 || auth.status === 403) return failure(401, 'Your session expired. Please sign in again.');
      if (!auth.ok) return failure(503, 'Sign-in could not be checked. Please try again.');
      const user = await auth.json();
      if (!user.id || user.is_anonymous) return failure(401, 'Please sign in to chat with Velli.');
      try {
        sources = await retrieveKnowledge({ messages, url, headers, signal, fetchImpl });
      } catch {
        return failure(503, 'Velli could not check the reference library. Please try again.');
      }
      // Durable, atomic quotas use this user's verified JWT, never a service-role key.
      const quota = await fetchImpl(`${url}/rest/v1/rpc/reserve_chat_request`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}', signal
      });
      if (!quota.ok) {
        const problem = await quota.json().catch(() => ({}));
        if (problem.code === 'P0001' && /^CHAT_(DAILY|MINUTE)_LIMIT$/.test(problem.message)) {
          return failure(429, problem.message === 'CHAT_DAILY_LIMIT'
            ? 'The daily beta chat allowance is used up. Please try again later.'
            : 'Velli is getting several messages. Please wait a minute and try again.', { 'Retry-After': '60' });
        }
        return failure(503, 'Velli is being set up. Please try again soon.');
      }
      upstream = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', signal,
        headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, messages: [{ role: 'system', content: COACHING_PROMPT },
          { role: 'system', content: knowledgeContext(sources) }, ...messages],
          max_completion_tokens: 1200, reasoning_effort: 'low', include_reasoning: false, stream: true })
      });
      if (upstream.status === 429) return failure(429, 'The AI service has reached its free allowance. Please try again later.', { 'Retry-After': '60' });
      if (upstream.status === 401 || upstream.status === 403) return failure(503, 'Velli is being set up. Please try again soon.');
      if (!upstream.ok || !upstream.body) return failure(502, 'Velli could not reply. Please try again.');
    } catch {
      aborter.abort();
      return failure(503, 'Velli could not connect. Please try again.');
    }
    const encoder = new TextEncoder();
    let cancelled = false;
    const body = new ReadableStream({
      async start(controller) {
        try {
          controller.enqueue(encoder.encode(JSON.stringify({ type: 'sources', sources }) + '\n'));
          let answer = '';
          for await (const event of groqEvents(upstream.body)) {
            if (cancelled) return;
            if (event.type === 'delta') answer += event.text;
            if (event.type === 'done') Object.assign(event, validatedAnswer(answer, sources));
            controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
          }
        } catch {
          if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify({ type: 'error', error: 'The reply was interrupted. Please resend your message.' }) + '\n'));
        } finally {
          aborter.abort();
          if (!cancelled) controller.close();
        }
      },
      cancel() { cancelled = true; aborter.abort(); }
    });
    return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' } });
  };
}

export default { fetch: createChatHandler() };
