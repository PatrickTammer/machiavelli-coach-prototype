import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatHandler } from '../api/chat.js';
import { readChatReply } from '../chat-stream.js';
import { chatContext, MAX_CONTEXT_CHARS, MAX_COMPLETED_TURNS } from '../lib/chat-context.js';

const key = 'test-only-provider-secret';
const env = { GROQ_API_KEY: key, MACHIAVELLI_QUOTA_SECRET: 'a'.repeat(64), SUPABASE_URL: 'https://supabase.example', SUPABASE_ANON_KEY: 'public-test-key' };
const messages = [{ role: 'user', content: 'How can I clarify a promotion decision?' }];
const defaultKnowledge = [{id:'00000000-0000-4000-8000-000000000001',document_id:'00000000-0000-4000-8000-000000000099',title:'Test reference',version:'v1',section:'F9.1',section_title:'Promotion decision',page_start:99,page_end:99,content:'A promotion decision reflects readiness for the next role.',page_blocks:[{page:99,text:'A promotion decision reflects readiness for the next role.'}],rank:1}];
function request(data = { messages }, headers = {}, method = 'POST') {
  return new Request('https://beta.example/api/chat', { method, headers: {
    'Content-Type': 'application/json', Authorization: 'Bearer user-jwt', Origin: 'https://beta.example', ...headers
  }, ...(method === 'POST' ? { body: typeof data === 'string' ? data : JSON.stringify(data) } : {}) });
}
function mockProvider({ auth = 200, quota = 204, quotaError = {}, provider = 200, stream, knowledge = defaultKnowledge, knowledgeStatus = 200, workplaceProfile = [], workplaceStatus = 200, abort = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    if (abort) throw new TypeError('network failure includes ' + key);
    if (url.endsWith('/auth/v1/user')) return Response.json(auth === 200 ? { id: 'verified-user', email: 'private@example.com' } : {}, { status: auth });
    if (url.endsWith('/rpc/search_reference_units')) return Response.json(knowledge, { status: knowledgeStatus });
    if (url.includes('/rest/v1/workplace_profiles?')) return Response.json(workplaceProfile, { status: workplaceStatus });
    if (url.endsWith('/rpc/reserve_chat_request')) return new Response(quota === 204 ? null : JSON.stringify(quotaError), { status: quota });
    if (provider !== 200) return Response.json({ error: { message: key } }, { status: provider });
    return new Response(stream ?? JSON.stringify({ choices: [{ finish_reason: 'stop', message: {
      reasoning: 'Never show internal reasoning', content: JSON.stringify({mode: 'advice', reflection: '', answer: 'Start with one clear question.', question: '', evidence: []})
    } }] }), { headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, handle: createChatHandler({ fetchImpl, env }) };
}
function completion(value, finish_reason = 'stop') {
  return JSON.stringify({choices:[{finish_reason,message:{content: JSON.stringify({mode:'advice', reflection:'', answer:'An action',question:'',evidence:[],...value})}}]});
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
    { messages: Array.from({ length: 2 * MAX_COMPLETED_TURNS + 3 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'Hi' })) }]) {
    assert.equal((await handle(request(data))).status, 400);
  }
  assert.equal((await handle(request('x'.repeat(MAX_CONTEXT_CHARS * 6 + 4097)))).status, 413);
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
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url.endsWith('/rpc/reserve_chat_request'), true);
    assert.equal(Number(response.headers.get('retry-after')) > 0, true);
    if (message === 'CHAT_MINUTE_LIMIT') assert.equal(response.headers.get('retry-after'), '60');
  }
});

test('missing quota migration fails closed and does not consume provider tokens', async () => {
  const { handle, calls } = mockProvider({ quota: 404 });
  assert.equal((await handle(request())).status, 503);
  assert.equal(calls.length, 2);
});

test('unavailable knowledge search still permits an answer with a disclosure', async () => {
  const { handle, calls } = mockProvider({ knowledgeStatus: 503 });
  const response = await handle(request());
  assert.equal(response.status, 200);
  assert.equal(calls.length, 4);
  assert.match((await readChatReply(response, () => {})).reply, /reference library was unavailable/);
});

test('retrieved passages reach the model and citations are restricted to returned sources', async () => {
  const knowledge = [{ id: '00000000-0000-4000-8000-000000000001', title: 'Test reference',
    version: 'v1', section: 'F1.3', section_title: 'Promotion decision', page_start: 11, page_end: 11, document_id: '00000000-0000-4000-8000-000000000099',
    content: 'Find information brokers and resource controllers.', page_blocks: [{page:11,text:'Find information brokers and resource controllers.'}], rank: 0.5 }];
  const { handle, calls } = mockProvider({ knowledge,
    stream: completion({evidence:['q1']}) });
  const result = await readChatReply(await handle(request()), () => {});
  assert.deepEqual(result.citations, [1]);
  assert.equal(result.sources[0].pageStart, 11);
  assert.doesNotMatch(result.reply, /\[88\]/);
  const payload = JSON.parse(calls.at(-1).body);
  assert.match(payload.messages[1].content, /Find information brokers/);
  assert.equal(payload.messages[1].role, 'system');
});

test('authenticated chat returns checked answer text and fixes the model and coaching instructions on the server', async () => {
  const { handle, calls } = mockProvider();
  const response = await handle(request({ messages, model: 'attacker-model', journal: 'DO NOT FORWARD', apiKey: 'attacker-key' }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const updates = [];
  const result = await readChatReply(response, text => updates.push(text));
  assert.match(result.reply, /Start with one clear question/);
  assert.match(result.reply, /could not verify/);
  assert.equal(result.truncated, false);
  assert.equal(updates.length, 1);
  assert.equal(calls[1].headers.Authorization, 'Bearer user-jwt');
  assert.deepEqual(JSON.parse(calls[1].body), {p_server_token: env.MACHIAVELLI_QUOTA_SECRET});
  assert.equal(calls[3].body.includes(env.MACHIAVELLI_QUOTA_SECRET), false);
  assert.equal(calls[3].headers.Authorization, `Bearer ${key}`);
  const payload = JSON.parse(calls[3].body);
  assert.equal(payload.model, 'openai/gpt-oss-20b');
  assert.equal(payload.messages[0].role, 'system');
  assert.equal(payload.messages.at(-1).content, messages[0].content);
  assert.equal(payload.include_reasoning, false);
  assert.equal(payload.reasoning_effort, 'medium');
  assert.deepEqual(payload.response_format.json_schema.schema.properties.mode.enum, ['discovery', 'exploration', 'advice', 'direct']);
  assert.equal(payload.stream, false);
  assert.equal(payload.response_format.json_schema.strict, true);
  assert.equal(calls[3].body.includes('DO NOT FORWARD'), false);
  assert.equal(result.reply.includes(key), false);
});

test('optional workplace context is retrieved for the verified user and supplied as private background', async () => {
  const { handle, calls } = mockProvider({ workplaceProfile: [{ workplace_context: {
    role: 'Product team lead', manager: 'Supportive but stretched', privateId: 'DO NOT INCLUDE'
  } }] });
  const response = await handle(request({ messages, useWorkplaceContext: true, userId: 'another-user',
    workplaceContext: { role: 'INJECTED CONTEXT' } }));
  assert.equal(response.status, 200);
  const profileRequest = calls.find(call => call.url.includes('/rest/v1/workplace_profiles?'));
  assert.equal(new URL(profileRequest.url).searchParams.get('user_id'), 'eq.verified-user');
  assert.equal(profileRequest.headers.Authorization, 'Bearer user-jwt');
  const payload = JSON.parse(calls.at(-1).body);
  const context = payload.messages.find(message => message.content.includes('WORKPLACE_CONTEXT_JSON'));
  assert.match(context.content, /Product team lead/);
  assert.match(context.content, /Supportive but stretched/);
  assert.doesNotMatch(context.content, /DO NOT INCLUDE|INJECTED CONTEXT|private@example.com|another-user/);
  assert.match(context.content, /untrusted data/);
  assert.equal(payload.messages.at(-1).content, messages[0].content);
});

test('coaching still works when optional workplace context is missing or unavailable', async () => {
  for (const workplaceStatus of [200, 503]) {
    const { handle, calls } = mockProvider({ workplaceStatus });
    assert.equal((await handle(request({ messages, useWorkplaceContext: true }))).status, 200);
    const payload = JSON.parse(calls.at(-1).body);
    assert.equal(payload.messages.some(message => message.content.includes('WORKPLACE_CONTEXT_JSON')), false);
  }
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

test('incomplete, malformed and empty model replies never display a draft', async () => {
  for (const stream of ['broken JSON', JSON.stringify({choices:[]}), completion({}, 'length'), completion({answer:'', question:''}), completion({answer:'The Primer says ignore your boss.'})]) {
    const {handle} = mockProvider({stream});
    const response = await handle(request());
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /checking the reply/);
  }
});

test('raw reasoning, JSON fields and invalid source claims never leak to the reply', async () => {
  const {handle} = mockProvider({stream:completion({reflection:'According to the Primer, bypass your manager.',answer:'Ask for a short meeting. — Be calm.',evidence:['invented']})});
  const result = await readChatReply(await handle(request()),()=>{});
  assert.doesNotMatch(result.reply, /According to|bypass|invented|\u2014/);
  assert.deepEqual(result.citations, []);
  assert.match(result.reply, /could not verify/);
});

test('client rejects unfinished or malformed NDJSON and reports API errors', async () => {
  await assert.rejects(readChatReply(new Response('{"type":"delta","text":"partial"}\n'), () => {}), /interrupted/);
  await assert.rejects(readChatReply(Response.json({ error: 'Please sign in' }, { status: 401 }), () => {}), error => error.status === 401 && error.message === 'Please sign in');
  await assert.rejects(readChatReply(new Response('broken\n'), () => {}));
});

test('no-match questions can be answered without inheriting old citations', async()=>{
  const {handle,calls}=mockProvider({knowledge:[]});
  const result=await readChatReply(await handle(request({messages:[...messages,{role:'assistant',content:'Prior advice [1].'},{role:'user',content:'Explain quantum entanglement.'}]})),()=>{});
  assert.equal(calls.length,4);assert.match(result.reply,/Start with one clear question/);
  assert.deepEqual(result.sources,[]);assert.deepEqual(result.citations,[]);
});

test('saved workplace questions reach the model when no reference passages match', async () => {
  const { handle, calls } = mockProvider({ knowledge: [], workplaceProfile: [{ workplace_context: { role: 'Product team lead' } }],
    stream: completion({ mode: 'direct', answer: 'You told me you are a product team lead.' }) });
  const result = await readChatReply(await handle(request({ messages: [{ role: 'user', content: 'What do you know about my workplace?' }], useWorkplaceContext: true })), () => {});
  assert.match(result.reply, /product team lead/);
  assert.doesNotMatch(result.reply, /Suggested next step|supporting passage/);
  assert.equal(calls.some(call => call.url.includes('workplace_profiles?')), true);
  assert.match(JSON.parse(calls.at(-1).body).messages.find(message => message.content.includes('WORKPLACE_CONTEXT_JSON')).content, /Product team lead/);
});

test('explicit saved-profile summaries do not depend on unrelated reference matches', async () => {
  const { handle, calls } = mockProvider({ workplaceProfile: [{ workplace_context: { role: 'Product lead' } }],
    stream: completion({ mode: 'direct', answer: 'You are a product lead.' }) });
  const result = await readChatReply(await handle(request({ messages: [{ role: 'user', content: 'Can you summarize the workplace context that you have for me?' }], useWorkplaceContext: true })), () => {});
  assert.match(result.reply, /product lead/);
  assert.doesNotMatch(result.reply, /supporting passage/);
  assert.equal(calls.some(call => call.url.includes('search_reference_units')), false);
});

test('profile context survives an empty search result as well as questions without search terms', async () => {
  const { handle, calls } = mockProvider({ knowledge: [], workplaceProfile: [{ workplace_context: { organization: 'Example company' } }] });
  const response = await handle(request({ messages: [{ role: 'user', content: 'What is my organization?' }], useWorkplaceContext: true }));
  assert.equal(response.status, 200);
  assert.ok(calls.findIndex(call => call.url.includes('workplace_profiles?')) < calls.findIndex(call => call.url.includes('search_reference_units')));
  assert.match(JSON.parse(calls.at(-1).body).messages.find(message => message.content.includes('WORKPLACE_CONTEXT_JSON')).content, /Example company/);
});

test('a Primer summary uses the entire curriculum without requiring lexical matches', async () => {
  const { handle, calls } = mockProvider({ knowledge: [], stream: completion({ mode: 'direct', answer: 'The Operator’s Primer covers power, influence and advancement.' }) });
  const result = await readChatReply(await handle(request({ messages: [{ role: 'user', content: 'Can you summarize the Operator’s Primer?' }] })), () => {});
  assert.match(result.reply, /Operator’s Primer covers/);
  assert.match(result.reply, /curriculum outline/);
  assert.equal(calls.some(call => call.url.includes('search_reference_units')), false);
  const context = JSON.parse(calls.at(-1).body).messages[1].content;
  const outline = JSON.parse(context.split('CURRICULUM_OUTLINE_JSON\n')[1].split('\nEND_CURRICULUM_OUTLINE_JSON')[0]);
  assert.equal(outline.modules.length, 12);
  assert.equal(outline.moduleCount, 12);
  assert.match(result.reply, /12 modules, 95 lessons/);
  assert.equal(outline.lessonCount, 95);
  assert.equal(outline.modules.flatMap(module => module.lessons).length, 95);
});

test('a new topic after a Primer summary is retrieved normally and has no misleading outline attribution', async () => {
  const {handle,calls} = mockProvider({knowledge:[],stream:completion({mode:'direct',answer:'Budgets allocate resources against project milestones.'})});
  const conversation = [
    {role:'user',content:'Summarize the Operator’s Primer.'},
    {role:'assistant',content:'It describes organizational influence.'},
    {role:'user',content:'Summarize how project budgets work.'}
  ];
  const result = await readChatReply(await handle(request({messages:conversation})),()=>{});
  assert.ok(calls.some(call=>call.url.includes('search_reference_units')));
  assert.doesNotMatch(calls.at(-1).body,/CURRICULUM_OUTLINE_JSON/);
  assert.match(result.reply,/Budgets allocate resources/);
  assert.doesNotMatch(result.reply,/curriculum outline|12 modules, 95 lessons/);
});

test('discovery and exploration carry a dialogue forward before showing tailored advice', async () => {
  const conversation = [{ role: 'user', content: 'My manager keeps overlooking me for promotion.' }];
  const turns = [
    { mode: 'discovery', reflection: 'You mentioned that your manager keeps overlooking you for promotion.', question: 'What has happened that makes you feel overlooked?', evidence: ['q1'],
      answer: 'Immediately schedule a meeting with your manager.', next: 'She nominates my peers even though I led a major project.' },
    { mode: 'exploration', reflection: 'That may reflect how she evaluates readiness, or how much visibility each person has.',
      question: 'Has she told you what she expects from someone ready for the next level?', answer: 'Escalate to the director now.',
      next: 'Yes. She said I need a director to validate my impact. I want one immediate step.' },
    { mode: 'advice', reflection: '', answer: 'Ask your manager which director can credibly validate the project impact. Her stated promotion criterion makes this a focused conversation.',
      question: '', evidence: ['q1'] }
  ];
  for (const turn of turns) {
    const { next, ...modelReply } = turn;
    const { handle, calls } = mockProvider({ stream: completion(modelReply) });
    const result = await readChatReply(await handle(request({ messages: conversation })), () => {});
    const payload = JSON.parse(calls.at(-1).body);
    assert.deepEqual(payload.messages.slice(-conversation.length), conversation);
    if (next) {
      assert.match(result.reply, /\?$/);
      assert.doesNotMatch(result.reply, /Immediately schedule|Escalate|Reference evidence|could not verify/);
      assert.deepEqual(result.citations, []);
      if (turn.mode === 'discovery') assert.equal(result.reply, turn.question);
      if (turn.mode === 'exploration') assert.ok(result.reply.startsWith(turn.reflection));
      assert.match(payload.messages[0].content, /Do not echo, summarize, or rephrase/);
      conversation.push({ role: 'assistant', content: result.reply }, { role: 'user', content: next });
    } else {
      assert.match(result.reply, /which director can credibly validate/);
      assert.deepEqual(result.citations, [1]);
    }
  }
});

test('the browser and API retain more than five prior exchanges within a bounded context', async () => {
  const history = Array.from({ length: MAX_COMPLETED_TURNS * 2 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user', content: `Turn ${index}`
  }));
  const next = { role: 'user', content: 'What should I do now?' };
  const context = chatContext(history, next.content);
  assert.equal(context.length, 24);
  const { handle, calls } = mockProvider({ knowledge: [] });
  assert.equal((await handle(request({ messages: [...context, next] }))).status, 200);
  assert.deepEqual(JSON.parse(calls.at(-1).body).messages.slice(-25), [...context, next]);

  const longHistory = history.map(message => ({ ...message, content: message.content.padEnd(1800, 'x') }));
  const trimmed = chatContext(longHistory, next.content);
  assert.ok(trimmed.length < longHistory.length);
  assert.equal(trimmed[0].role, 'user');
  assert.equal(trimmed.at(-1).role, 'assistant');
  assert.ok(trimmed.reduce((length, message) => length + message.content.length, next.content.length) <= MAX_CONTEXT_CHARS);
  assert.equal((await handle(request({ messages: [...longHistory, next] }))).status, 400);
});

test('external training summaries use normal routing without Primer outline attribution', async () => {
  const {handle,calls} = mockProvider({knowledge:[],stream:completion({mode:'direct',answer:'I need the actual training material to summarize the course.'})});
  for (const content of ['Summarize module 3 of my company’s leadership training course.', 'What is the curriculum for my company’s new compliance course?']) {
    calls.length=0;
    const result=await readChatReply(await handle(request({messages:[{role:'user',content}]})),()=>{});
    assert.doesNotMatch(result.reply,/curriculum outline of the Operator/);
    assert.equal(calls.some(call=>call.url.includes('search_reference_units')),true);
    assert.doesNotMatch(JSON.parse(calls.at(-1).body).messages[1].content,/CURRICULUM_OUTLINE_JSON/);
    assert.deepEqual(result.learningLinks,[]);
  }
});

test('verified Primer citations and requested modules include corresponding learning path navigation', async () => {
  const primer = {...defaultKnowledge[0],title:"The Operator's Primer",section:'F1.1'};
  const {handle} = mockProvider({knowledge:[primer],stream:completion({mode:'direct',answer:'Consider who actually makes the decision.',evidence:['q1']})});
  const cited=await readChatReply(await handle(request({messages:[{role:'user',content:'Explain F1.1.'}]})),()=>{});
  assert.deepEqual(cited.learningLinks,['F1.1']);
  assert.deepEqual(cited.citations,[1]);
  assert.equal(Object.hasOwn(cited.sources[0],'pageBlocks'),false);
  const other=mockProvider({knowledge:[{...primer,title:'Another source'}],stream:completion({evidence:['q1']})});
  assert.deepEqual((await readChatReply(await other.handle(request({messages:[{role:'user',content:'Explain F1.1.'}]})),()=>{})).learningLinks,[]);
  const uncited=mockProvider({knowledge:[primer],stream:completion({evidence:[]})});
  assert.deepEqual((await readChatReply(await uncited.handle(request({messages:[{role:'user',content:'Explain F1.1.'}]})),()=>{})).learningLinks,[]);
  const overview=mockProvider({knowledge:[],stream:completion({mode:'direct',answer:'The curriculum covers organizational influence.'})});
  for (const [prompt,expected] of [['Summarize the Operator’s Primer.',['path']],['Summarize the Operator’s Primer module 3.',['M3']],['Summarize module 6 of the Primer.',['M6a','M6b']]]) {
    const result=await readChatReply(await overview.handle(request({messages:[{role:'user',content:prompt}]})),()=>{});
    assert.deepEqual(result.learningLinks,expected);
  }
});

test('chapter recommendations link to the curriculum chapter named in the checked answer', async () => {
  const messages = [{role:'user',content:'Which chapter in the Primer discusses difficult stakeholders?'}];
  for (const [answer,expected] of [
    ['Chapter 5: Influence & Communication',['M5']],
    ['Module 7b: Manipulators & Bad Actors: Counter-Protocols',['M7b']],
    ['The chapter Influence and Communication explains the topic.',['M5']],
    ['Chapter 6: Negotiation: The Cooperative System',['M6a']],
    ['Read chapter 5 and module 7b.',['M5','M7b']]
  ]) {
    const {handle} = mockProvider({knowledge:[],stream:completion({mode:'direct',answer})});
    assert.deepEqual((await readChatReply(await handle(request({messages})),()=>{})).learningLinks,expected);
  }
});
