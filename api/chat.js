import { coachingResponseFormat, renderCoachingResponse } from '../lib/coaching-response.js';
import { COACHING_PROMPT } from '../lib/coaching-prompt-v2.js';
import { retrieveKnowledge, knowledgeContext } from '../lib/knowledge-v2.js';
import { workplaceContextMessage } from '../lib/workplace-context.js';

const PUBLIC_SUPABASE_URL = 'https://xejtafyxfplzunuqolvz.supabase.co';
const PUBLIC_SUPABASE_KEY = 'sb_publishable_2YTRK9fux_7_rG8k32x-zw_QK_3dP8l';
const MODEL = 'openai/gpt-oss-20b';
const MAX_BODY_BYTES = 40000;

function failure(status, message, headers = {}) {
  return Response.json({ error: message }, {
    status, headers: { 'Cache-Control': 'no-store', ...headers }
  });
}

function checkedReply(result, sources = []) {
  const events = [{ type: 'sources', sources: sources.filter(source => result.citations.includes(source.number)) },
    { type: 'delta', text: result.text }, { type: 'done', ...result, truncated: false }];
  return new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n', {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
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
  const { messages, useWorkplaceContext } = JSON.parse(text);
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
  return { messages: clean, useWorkplaceContext: useWorkplaceContext === true };
}

export function createChatHandler({ fetchImpl = fetch, env = process.env } = {}) {
  return async function chat(request) {
    if (request.method !== 'POST') return failure(405, 'Use POST to send a message.', { Allow: 'POST' });
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return failure(403, 'Send messages from the beta app.');
    const token = request.headers.get('authorization');
    if (!token?.match(/^Bearer [^\s]+$/i) || token.length > 8192) return failure(401, 'Please sign in to chat with Velli.');
    let messages, useWorkplaceContext;
    try { ({ messages, useWorkplaceContext } = await readMessages(request)); }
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
      if (!sources.length) {
        aborter.abort();
        return checkedReply({ text: 'I could not find a supporting passage for that question in the reference library. Try describing a workplace situation and the outcome you want, or ask about a specific Primer principle. I will look for relevant evidence before suggesting a next step.',
          citations: [], evidenceStatus: 'no_support' });
      }
      let privateContext = null;
      if (useWorkplaceContext) {
        try {
          // The verified user's token and row-level security scope this retrieval.
          const profile = await fetchImpl(`${url}/rest/v1/workplace_profiles?select=workplace_context&user_id=eq.${encodeURIComponent(user.id)}&limit=1`, { headers, signal });
          if (profile.ok) {
            const rows = await profile.json();
            if (Array.isArray(rows)) privateContext = workplaceContextMessage(rows[0]?.workplace_context);
          }
        } catch {
          // Coaching remains available if an optional context document cannot be retrieved.
        }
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
          { role: 'system', content: knowledgeContext(sources) }, ...(privateContext ? [privateContext] : []), ...messages],
          max_completion_tokens: 1800, reasoning_effort: 'low', include_reasoning: false,
          response_format: coachingResponseFormat(sources), stream: false })
      });
      if (upstream.status === 429) return failure(429, 'The AI service has reached its free allowance. Please try again later.', { 'Retry-After': '60' });
      if (upstream.status === 401 || upstream.status === 403) return failure(503, 'Velli is being set up. Please try again soon.');
      if (!upstream.ok) return failure(502, 'Velli could not reply. Please try again.');
    } catch {
      aborter.abort();
      return failure(503, 'Velli could not connect. Please try again.');
    }
    try {
      const payload = await upstream.json();
      const choice = payload.choices?.[0];
      if (choice?.finish_reason !== 'stop') throw new Error('Incomplete response');
      const result = renderCoachingResponse(choice.message?.content, sources, messages);
      // No unvalidated draft, JSON, or model-generated citation reaches the browser.
      return checkedReply(result, sources);
    } catch {
      return failure(502, 'Velli could not finish checking the reply. Please try again.');
    } finally { aborter.abort(); }

  };
}

export default { fetch: createChatHandler() };
