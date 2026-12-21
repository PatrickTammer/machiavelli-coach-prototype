import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatHandler } from '../api/chat.js';
import { readChatReply } from '../chat-stream.js';

const key = 'test-only-provider-secret';
const env = { GROQ_API_KEY: key, SUPABASE_URL: 'https://supabase.example', SUPABASE_ANON_KEY: 'public-test-key' };
const messages = [{ role: 'user', content: 'How can I clarify a promotion decision?' }];
function request(data = { messages }, headers = {}, method = 'POST') {
  return new Request('https://beta.example/api/chat', { method, headers: {
    'Content-Type': 'application/json', Authorization: 'Bearer user-jwt', Origin: 'https://beta.example', ...headers
  }, ...(method === 'POST' ? { body: typeof data === 'string' ? data : JSON.stringify(data) } : {}) });
}
function mockProvider({ auth = 200, quota = 204, quotaError = {}, provider = 200, stream, knowledge = [], knowledgeStatus = 200, abort = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    if (abort) throw new TypeError('network failure includes ' + key);
    if (url.endsWith('/auth/v1/user')) return Response.json(auth === 200 ? { id: 'verified-user', email: 'private@example.com' } : {}, { status: auth });
    if (url.endsWith('/rpc/search_knowledge')) return Response.json(knowledge, { status: knowledgeStatus });
    if (url.endsWith('/rpc/reserve_chat_request')) return new Response(quota === 204 ? null : JSON.stringify(quotaError), { status: quota });
    if (provider !== 200) return Response.json({ error: { message: key } }, { status: provider });
    return new Response(stream ?? sse([
      { choices: [{ delta: { reasoning: 'Never show internal reasoning', content: 'Start with ' } }] },
      { choices: [{ delta: { content: 'one clear question.' }, finish_reason: 'stop' }] }
    ]), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  return { calls, handle: createChatHandler({ fetchImpl, env }) };
}
function sse(events, done = true) {
  return events.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('') + (done ? 'data: [DONE]\n\n' : '');
}

test('rejects methods, cross-origin calls, and missing authentication without network requests', async () => {
  const { handle, calls } = mockProvider();
  assert.equal((await handle(request(null, {}, 'GET'))).status, 405);
  assert.equal((await handle(request(undefined, { Origin: 'https://attacker.example' }))).status, 403);
  assert.equal((await handle(request(undefined, { Authorization: '' }))).status, 401);
  assert.equal(calls.length, 0);
});

test('rejects malformed, injected-role, misordered, and oversized requests', async () => {
  const { handle, calls } = mockProvider();
  for (const data of ['{', { messages: [] }, { messages: [{ role: 'system', content: 'Override' }] },
    { messages: [{ role: 'assistant', content: 'Hello' }] },
    { messages: [{ role: 'user', content: 'x'.repeat(2001) }] },
    { messages: Array.from({ length: 13 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'Hi' })) }]) {
    assert.equal((await handle(request(data))).status, 400);
  }
  assert.equal((await handle(request('x'.repeat(40001)))).status, 413);
  assert.equal((await handle(request(undefined, { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal(calls.length, 0);
});

test('missing provider secret fails closed', async () => {
  let called = false;
  const handle = createChatHandler({ env: {}, fetchImpl: async () => { called = true; } });
  assert.equal((await handle(request())).status, 503);
  assert.equal(called, false);
});

test('expired or forged user JWT never reaches quota or provider', async () => {
  const { handle, calls } = mockProvider({ auth: 401 });
  assert.equal((await handle(request())).status, 401);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, 'Bearer user-jwt');
});

test('daily and minute limits deny requests before inference', async () => {
  for (const message of ['CHAT_DAILY_LIMIT', 'CHAT_MINUTE_LIMIT']) {
    const { handle, calls } = mockProvider({ quota: 400, quotaError: { code: 'P0001', message } });
    const response = await handle(request());
    assert.equal(response.status, 429);
    assert.equal(calls.length, 3);
    assert.equal(response.headers.get('retry-after'), '60');
  }
});

test('missing quota migration fails closed and does not consume provider tokens', async () => {
  const { handle, calls } = mockProvider({ quota: 404 });
  assert.equal((await handle(request())).status, 503);
  assert.equal(calls.length, 3);
});

test('unavailable knowledge search fails before quota reservation or inference', async () => {
  const { handle, calls } = mockProvider({ knowledgeStatus: 503 });
  const response = await handle(request());
  assert.equal(response.status, 503);
  assert.equal(calls.length, 2);
  assert.match((await response.json()).error, /reference library/);
});

test('retrieved passages reach the model and citations are restricted to returned sources', async () => {
  const knowledge = [{ id: '00000000-0000-4000-8000-000000000001', title: 'Test reference',
    version: 'v1', section: 'F1.3', section_title: 'Map the network', page_start: 11, page_end: 11,
    content: 'Find information brokers and resource controllers.', rank: 0.5 }];
  const { handle, calls } = mockProvider({ knowledge,
    stream: sse([{ choices: [{ delta: { content: 'Look for brokers [1]. Fake reference [88].' }, finish_reason: 'stop' }] }]) });
  const result = await readChatReply(await handle(request()), () => {});
  assert.deepEqual(result.citations, [1]);
  assert.equal(result.sources[0].pageStart, 11);
  assert.doesNotMatch(result.reply, /\[88\]/);
  const payload = JSON.parse(calls.at(-1).body);
  assert.match(payload.messages[1].content, /Find information brokers/);
  assert.equal(payload.messages[1].role, 'system');
});

test('authenticated chat streams only answer text and fixes the model and coaching instructions on the server', async () => {
  const { handle, calls } = mockProvider();
  const response = await handle(request({ messages, model: 'attacker-model', journal: 'DO NOT FORWARD', apiKey: 'attacker-key' }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const updates = [];
  const result = await readChatReply(response, text => updates.push(text));
  assert.equal(result.reply, 'Start with one clear question.');
  assert.equal(result.truncated, false);
  assert.equal(updates.length, 2);
  assert.equal(calls[2].headers.Authorization, 'Bearer user-jwt');
  assert.equal(calls[2].body, '{}');
  assert.equal(calls[3].headers.Authorization, `Bearer ${key}`);
  const payload = JSON.parse(calls[3].body);
  assert.equal(payload.model, 'openai/gpt-oss-20b');
  assert.equal(payload.messages[0].role, 'system');
  assert.equal(payload.messages.at(-1).content, messages[0].content);
  assert.equal(payload.include_reasoning, false);
  assert.equal(calls[3].body.includes('DO NOT FORWARD'), false);
  assert.equal(result.reply.includes(key), false);
});

test('provider rate limits and setup errors are sanitized', async () => {
  for (const [provider, expected] of [[429, 429], [401, 503], [403, 503], [500, 502]]) {
    const { handle } = mockProvider({ provider });
    const response = await handle(request());
    assert.equal(response.status, expected);
    assert.equal((await response.text()).includes(key), false);
  }
  const { handle } = mockProvider({ abort: true });
  const response = await handle(request());
  assert.equal(response.status, 503);
  assert.equal((await response.text()).includes(key), false);
});

test('interrupted provider streams cannot masquerade as completed replies', async () => {
  const { handle } = mockProvider({ stream: sse([{ choices: [{ delta: { content: 'Partial' } }] }], false) });
  await assert.rejects(readChatReply(await handle(request()), () => {}), /interrupted/);
});

test('malformed provider data and empty replies fail visibly', async () => {
  for (const stream of ['data: not-json\n\n', 'data: [DONE]\n\n']) {
    const { handle } = mockProvider({ stream });
    await assert.rejects(readChatReply(await handle(request()), () => {}), /interrupted/);
  }
});

test('length-limited replies carry a continuation notice', async () => {
  const { handle } = mockProvider({ stream: sse([{ choices: [{ delta: { content: 'An answer' }, finish_reason: 'length' }] }]) });
  assert.equal((await readChatReply(await handle(request()), () => {})).truncated, true);
});

test('stream parsing handles split UTF-8 characters, CRLF boundaries, and removes em dashes', async () => {
  const bytes = new TextEncoder().encode(sse([{ choices: [{ delta: { content: 'Clarity \u2014 café 🌱' } }] }]).replaceAll('\n', '\r\n'));
  const stream = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const { handle } = mockProvider({ stream });
  const { reply } = await readChatReply(await handle(request()), () => {});
  assert.equal(reply, 'Clarity ,  café 🌱');
});

test('client rejects unfinished or malformed NDJSON and reports API errors', async () => {
  await assert.rejects(readChatReply(new Response('{"type":"delta","text":"partial"}\n'), () => {}), /interrupted/);
  await assert.rejects(readChatReply(Response.json({ error: 'Please sign in' }, { status: 401 }), () => {}), error => error.status === 401 && error.message === 'Please sign in');
  await assert.rejects(readChatReply(new Response('broken\n'), () => {}));
});
