const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const origin = 'https://machiavelli.test';
const fixture = `
  let user = { id: 'fixture-A', email: 'fixture-A@example.test' }, authCallback;
  let initialSessionError = location.search.includes('session-error');
  if (initialSessionError) user = null;
  const session = () => user ? { user, access_token: 'fixture-token-' + user.id } : null;
  const profiles = new Map(['fixture-A', 'fixture-B'].map(id => [id, {
    workplace_context: {}, onboarding_seen: true, revision: 0
  }]));
  const rows = new Map(['fixture-A', 'fixture-B'].map(id => [id, [{
    id: id + '-note', type: 'Note', title: id + ' journal', content: id + ' private note', created_at: '2026-01-01T00:00:00Z'
  }]]));
  const chatStorage = 'fixture:chat-history';
  const readChats = () => JSON.parse(localStorage.getItem(chatStorage) || '{"threads":[],"turns":[]}');
  const writeChats = value => localStorage.setItem(chatStorage, JSON.stringify(value));
  function chatTable(table) {
    const filters = {};
    const query = {select:()=>query, eq:(key,value)=>{filters[key]=value;return query;}, order:()=>query,
      range:async (start,end)=>{
        const records = readChats()[table === 'chat_conversations' ? 'threads' : 'turns'];
        const matches = records.filter(row=>row.user_id===user?.id && Object.entries(filters).every(([key,value])=>row[key]===value));
        return {data:matches.slice(start,end+1)};
      }, delete:()=>({eq:(_key,id)=>({eq:async (_owner,owner)=>{
        const saved = readChats(); if (owner !== user?.id) return {error:{message:'account mismatch'}};
        saved.threads=saved.threads.filter(row=>row.id!==id || row.user_id!==owner);
        saved.turns=saved.turns.filter(row=>row.conversation_id!==id || row.user_id!==owner);writeChats(saved);return {error:null};
      }})})};
    return query;
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  window.qa = {
    readDelay: 0, readError: false, writeDelay: 0, writeError: false, authError: false, signupDelay: 0, profileDelay: 0, chatWriteError: false,
    change(id) { user = id ? { id, email: id + '@example.test' } : null; authCallback?.('SIGNED_IN', session()); },
    silentChange(id) { user = {id,email:id+'@example.test'}; },
    readChats, rows, profiles
  };
  window.supabase = { createClient: () => ({
    auth: {
      getSession: async () => { if (initialSessionError) { initialSessionError = false; throw new Error('startup session failure'); } return {data:{session:session()}}; },
      onAuthStateChange(callback) {authCallback = callback;},
      signOut: async () => {qa.change(null);return {error:null};},
      signInWithPassword: async () => { if (qa.authError) throw new Error('simulated network failure'); qa.change('fixture-A'); return {data:{session:session()}}; },
      signUp: async () => { await pause(qa.signupDelay); return {data:{session:null},error:null}; }
    },
    rpc: async (name, value) => {
      if (name !== 'append_chat_turn' || qa.chatWriteError || value.p_owner !== user?.id) return {error:{message:'synthetic chat write failure'}};
      const saved=readChats();
      let thread=saved.threads.find(row=>row.id===value.p_conversation && row.user_id===value.p_owner);
      if (!thread && value.p_create) {thread={id:value.p_conversation,user_id:value.p_owner,title:value.p_title};saved.threads.unshift(thread);}
      if (!thread) return {error:{message:'chat missing'}};
      if (!saved.turns.some(row=>row.id===value.p_turn)) saved.turns.push({id:value.p_turn,conversation_id:thread.id,user_id:thread.user_id,user_message:value.p_user,assistant_message:value.p_assistant,sources:value.p_sources,citations:value.p_citations,learning_links:value.p_learning_links});
      thread.updated_at=new Date().toISOString();writeChats(saved);return {error:null};
    },
    from: table => table.startsWith('chat_') ? chatTable(table) : ({
      select: () => ({eq: (_field, owner) => ({
        order: async () => { const value = [...(rows.get(owner) || [])]; await pause(qa.readDelay); return qa.readError ? {error:{message:"synthetic read failure"}} : {data:value}; },
        maybeSingle: async () => {await pause(qa.profileDelay);return {data:profiles.get(owner) || null};}
      })}),
      insert: value => ({select: () => ({single: async () => {
        await pause(qa.writeDelay);
        if (qa.writeError) return {error:{message:'simulated write failure'}};
        if (profiles.has(value.user_id)) return {error:{code:'23505'}};
        profiles.set(value.user_id, {...value, revision:0});
        return {data:{revision:0}};
      }})}),
      update: values => ({eq: (_field, owner) => ({eq: (_revision, expected) => ({select: () => ({maybeSingle: async () => {
        await pause(qa.writeDelay);
        if (qa.writeError) return {error:{message:'simulated write failure'}};
        const current = profiles.get(owner);
        if (!current || current.revision !== expected) return {data:null,error:null};
        const revision = current.revision + 1;
        profiles.set(owner, {...current,...values,revision});
        return {data:{revision}};
      }})})})}),
      delete: () => ({eq: (_id, widgetId) => ({eq: async (_owner, owner) => {
        rows.set(owner, (rows.get(owner) || []).filter(row => row.id !== widgetId)); return {error:null};
      }})}),
      upsert: async value => {
        const fail = qa.writeError; await pause(qa.writeDelay);
        if (fail) return {error:{message:'simulated insert failure'}};
        if (table === 'journal_widgets') {
          const accountRows = rows.get(value.user_id) || [];
          if (!accountRows.some(row => row.id === value.id)) accountRows.push({...value,created_at:'2026-01-01T00:00:00Z'});
          rows.set(value.user_id,accountRows);
        }
        return {error:null};
      }
    })
  })};`;

async function run() {
  const executablePath = process.env.CHROME_PATH || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800}});
    let chatShouldSucceed = false, sdkBlocked = false, sdkRequests = 0;
    const chatRequests = [];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/api/chat') {
          chatRequests.push({body:route.request().postDataJSON(),authorization:route.request().headers().authorization});
          if (chatShouldSucceed) return route.fulfill({status:200,contentType:'application/x-ndjson',body:[{type:'sources',sources:[{number:1,title:'The Operator’s Primer',section:'F1.1',sectionTitle:'Fixture',pageStart:3,pageEnd:3,excerpt:'Fixture evidence.'}]},{type:'delta',text:'Synthetic coaching answer.'},{type:'done',text:'Synthetic coaching answer.',citations:[1],learningLinks:['F1.1']}].map(JSON.stringify).join('\n')+'\n'});
          await new Promise(resolve => setTimeout(resolve, 250));
          return route.fulfill({status:500,contentType:'application/json',body:'{"error":"fixture failure"}'});
        }
        const file = path.resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({status:404,body:''});
        const contentType = {'.js':'application/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.json':'application/json'}[path.extname(file)] || 'application/octet-stream';
        return route.fulfill({contentType,body:fs.readFileSync(file)});
      }
      if (url.hostname === 'cdn.jsdelivr.net') {sdkRequests++; if(sdkBlocked) return route.abort('failed'); return route.fulfill({contentType:'application/javascript',body:fixture});}
      if (url.pathname.includes('/rest/v1/')) return route.fulfill({contentType:'application/json',body:'[]'});
      return route.fulfill({status:200,contentType:'text/html',body:''});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const nav = name => page.locator(`[data-view="${name}"]:visible`).first().click();
    const start = async () => { await page.goto(origin); await page.locator('#beta-auth-gate').waitFor({state:'hidden'}); };
    await page.goto(origin + '/?session-error');
    await page.waitForFunction(() => document.querySelector('#beta-status').textContent.includes('Could not connect'));
    await page.locator('#beta-email').fill('fixture@example.test');
    await page.locator('#beta-password').fill('testpassword');
    await page.locator('#beta-submit').click();
    await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    assert.equal(await page.locator('.app').evaluate(app => app.inert), false);
    assert.equal(await page.evaluate(async () => (await window.MachiavelliAuth.getSession()).userId), 'fixture-A');
    console.log('Recover from initial session rejection: PASS');
    sdkBlocked = true;
    await page.goto(origin + '/?session-error');
    await page.waitForFunction(()=>document.querySelector('#beta-status').textContent.includes('Could not load the Supabase client'));
    const requestsBeforeRetry = sdkRequests;
    sdkBlocked = false;
    await page.locator('#beta-email').fill('fixture@example.test');
    await page.locator('#beta-password').fill('testpassword');
    await page.locator('#beta-submit').click();
    await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    assert.equal(sdkRequests, requestsBeforeRetry+1);
    console.log('Recover from SDK download failure without reloading: PASS');
    await start();
    await nav('journal');
    await page.getByText('fixture-A private note').waitFor();
    await page.locator('#widget-title').fill('A unsaved title');
    await page.locator('#widget-body').fill('A unsaved body');
    await page.evaluate(() => { qa.readDelay = 400; qa.change('fixture-A'); qa.readDelay = 0; qa.change('fixture-B'); });
    await nav('journal');
    await page.getByText('fixture-B private note').waitFor();
    await page.waitForTimeout(450);
    assert.equal(await page.getByText('fixture-A private note').count(), 0);
    assert.equal(await page.locator('#widget-title').inputValue(), '');
    assert.equal(await page.locator('#widget-body').inputValue(), '');
    console.log('Account-switch isolation and late Journal response: PASS');

    await page.locator('#widget-title').fill('Failed note');
    await page.locator('#widget-body').fill('Keep me');
    await page.evaluate(() => { qa.writeError = true; });
    await page.locator('#create-widget').click();
    await page.waitForFunction(() => !document.querySelector('#create-widget').disabled);
    assert.equal(await page.locator('#widget-body').inputValue(), 'Keep me');
    await page.evaluate(() => {qa.writeError = false; qa.writeDelay = 300;});
    await page.locator('#create-widget').click();
    await page.locator('#widget-body').fill('New draft');
    await page.waitForFunction(() => !document.querySelector('#create-widget').disabled);
    assert.equal(await page.locator('#widget-body').inputValue(), 'New draft');
    assert.equal(await page.evaluate(() => qa.rows.get('fixture-B').filter(row => row.title === 'Failed note').length), 1);
    console.log('Failed save, retry and concurrent Journal edits: PASS');
    await page.evaluate(() => {qa.readError = true; qa.writeDelay = 0;});
    await page.locator('#widget-title').fill('Saved during read failure');
    await page.locator('#widget-body').fill('Saved note body');
    await page.locator('#create-widget').click();
    await page.getByText('Saved during read failure', {exact:true}).waitFor();
    await page.waitForFunction(() => !document.querySelector('#create-widget').disabled);
    assert.equal(await page.locator('#widget-body').inputValue(), '');
    assert.match(await page.locator('#toast').innerText(), /Could not refresh/);
    await page.getByRole('button', {name:'Remove Saved during read failure'}).click();
    await page.getByText('Saved during read failure', {exact:true}).waitFor({state:'detached'});
    assert.equal(await page.evaluate(() => qa.rows.get('fixture-B').some(row => row.title === 'Saved during read failure')), false);
    await page.evaluate(() => {qa.readError = false; qa.rows.get('fixture-B').push({id:'new-remote-note',type:'Note', title:'Remote note',content:'Remote note body',created_at:'2026-01-01T00:00:00Z'});});
    await nav('home'); await nav('journal');
    await page.getByText('Remote note', {exact:true}).waitFor();
    console.log('Confirmed Journal writes/deletes survive failed reads, reopening refreshes: PASS');

    await page.evaluate(() => {qa.authError = true;qa.change(null);});
    await page.locator('#beta-email').fill('fixture@example.test');
    await page.locator('#beta-password').fill('testpassword');
    await page.locator('#beta-submit').click();
    await page.waitForFunction(() => !document.querySelector('#beta-submit').disabled);
    assert.match(await page.locator('#beta-status').innerText(), /Could not connect/);
    await page.locator('#beta-toggle').click();
    await page.evaluate(() => {qa.signupDelay = 300;});
    await page.locator('#beta-submit').click();
    assert.equal(await page.locator('#beta-toggle').isDisabled(), true);
    await page.waitForFunction(() => !document.querySelector('#beta-submit').disabled);
    assert.match(await page.locator('#beta-status').innerText(), /Check your email/);
    console.log('Rejected sign-in and pending-signup mode: PASS');
    await page.evaluate(() => qa.change('fixture-A'));

    await page.locator('[data-go="lesson"]:visible').click();
    await page.locator('#step-reflect').click();
    await page.locator('#reflect-situation').fill('Synthetic draft to recover');
    await page.reload();
    await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    await page.locator('[data-go="lesson"]:visible').click();
    await page.locator('#step-reflect').click();
    assert.equal(await page.locator('#reflect-situation').inputValue(), 'Synthetic draft to recover');
    await page.evaluate(() => qa.change('fixture-B'));
    await page.locator('[data-go="lesson"]:visible').click();
    await page.locator('#step-reflect').click();
    assert.equal(await page.locator('#reflect-situation').inputValue(), '');
    await page.evaluate(() => qa.change('fixture-A'));
    await page.locator('[data-go="lesson"]:visible').click();
    await page.locator('#step-reflect').click();
    assert.equal(await page.locator('#reflect-situation').inputValue(), '');
    await nav('path');
    const other = await context.newPage();
    await other.goto(origin);
    await other.locator('#beta-auth-gate').waitFor({state:'hidden'});
    await other.locator('[data-view="path"]:visible').first().click();
    await page.locator('[data-lesson="F1.1"]').click();
    await page.locator('#step-apply').click(); await page.locator('#finish-lesson').click();
    await other.locator('[data-lesson="F1.2"]').click();
    await other.locator('#step-apply').click(); await other.locator('#finish-lesson').click();
    await page.waitForFunction(() => document.querySelector('#path-progress-count').textContent.startsWith('2 of'));
    assert.match(await other.locator('#path-progress-count').innerText(), /^2 of/);
    await other.close();
    console.log('Learning draft reload, account isolation and concurrent progress: PASS');

    await page.locator('#velli-toggle').click();
    await page.locator('#chat-message').fill('first user text');
    await page.locator('#send-message').click();
    await page.locator('#chat-message').fill('new text that must survive');
    await page.locator('.chat-retry').waitFor();
    assert.equal(await page.locator('#chat-message').inputValue(), 'new text that must survive');
    await page.locator('#velli-close').click();
    console.log('Chat composer preserved on provider failure: PASS');

    await page.evaluate(() => {qa.profileDelay = 400;qa.change('fixture-B');});
    await nav('situation'); await nav('journal'); await page.waitForTimeout(450);
    assert.equal(await page.locator('.view.active').getAttribute('id'), 'view-journal');
    console.log('Delayed workplace navigation: PASS');

    await page.evaluate(() => {qa.profileDelay=0;qa.writeDelay=600;qa.change('fixture-C');});
    await nav('situation');
    await page.locator('#onboarding-context-form textarea[name="role"]').fill('First submitted job');
    await page.locator('#onboarding-context-form button[type="submit"]').click();
    await nav('account');
    const job = page.locator('#account-context-form textarea[name="role"]');
    const saveProfile = page.locator('#account-context-form button[type="submit"]');
    assert.equal(await saveProfile.isDisabled(), true);
    await job.fill('Newer job draft');
    await page.waitForFunction(() => !document.querySelector('#account-context-form button[type="submit"]').disabled);
    assert.equal(await job.inputValue(), 'Newer job draft');
    assert.match(await page.locator('#account-context-status').innerText(), /newer edits/);
    assert.equal(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context.role), 'First submitted job');
    await page.evaluate(() => qa.writeDelay=20);
    await saveProfile.click();
    await page.waitForFunction(() => !document.querySelector('#account-context-form button[type="submit"]').disabled);
    assert.equal(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context.role), 'Newer job draft');
    assert.equal(await page.evaluate(() => qa.profiles.get('fixture-C').revision), 1);

    await job.fill('Local revised job');
    await page.locator('#account-context-form textarea[name="manager"]').fill('Local manager edit');
    await page.evaluate(() => {
      const saved=qa.profiles.get('fixture-C');
      qa.profiles.set('fixture-C',{...saved,revision:saved.revision+1,workplace_context:{role:'Remote job change',organization:'Remote organization'}});
    });
    await saveProfile.click();
    await page.waitForFunction(() => document.querySelector('#account-context-status').textContent.includes('changed in another session')
      && !document.querySelector('#account-context-form button[type="submit"]').disabled);
    assert.equal(await job.inputValue(), 'Local revised job');
    assert.equal(await page.locator('#account-context-form textarea[name="manager"]').inputValue(), 'Local manager edit');
    assert.equal(await page.locator('#account-context-form textarea[name="organization"]').inputValue(), 'Remote organization');
    assert.equal(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context.role), 'Remote job change');
    await saveProfile.click();
    await page.waitForFunction(() => !document.querySelector('#account-context-form button[type="submit"]').disabled);
    assert.deepEqual(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context), {
      role:'Local revised job',organization:'Remote organization',manager:'Local manager edit'
    });
    await job.fill('Save during account transition');
    await page.evaluate(() => qa.writeDelay=600);
    await saveProfile.click();
    await page.evaluate(() => qa.change('fixture-B'));
    await nav('account');
    assert.equal(await job.inputValue(), '');
    await page.evaluate(() => qa.change('fixture-C'));
    await nav('account');
    await page.waitForFunction(() => !document.querySelector('#account-context-form button[type="submit"]').disabled);
    assert.equal(await job.inputValue(), 'Save during account transition');
    console.log('Profile drafts, serialized saves, revision conflicts and account transitions: PASS');
    await page.locator('#clear-context').click();
    await job.fill('Job entered after clearing');
    await page.waitForFunction(() => !document.querySelector('#clear-context').disabled);
    assert.deepEqual(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context), {});
    assert.equal(await job.inputValue(), 'Job entered after clearing');
    for (const field of ['organization','manager']) assert.equal(await page.locator(`#account-context-form textarea[name="${field}"]`).inputValue(), '');
    await saveProfile.click();
    await page.waitForFunction(() => !document.querySelector('#clear-context').disabled);
    assert.deepEqual(await page.evaluate(() => qa.profiles.get('fixture-C').workplace_context), {role:'Job entered after clearing'});
    console.log('Clear profile preserves only edits entered after clear: PASS');

    await page.setViewportSize({width:320,height:568}); await nav('home');
    await page.locator('#velli-toggle').click();
    const scrollable = await page.locator('#velli-drawer').evaluate(drawer => drawer.scrollHeight > drawer.clientHeight);
    assert.equal(scrollable, true);
    await page.locator('#send-message').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#send-message').evaluate(button => {const r = button.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === button;}), true);
    await page.locator('#velli-close').click();
    await page.evaluate(() => qa.change(null));
    await page.setViewportSize({width:375,height:300});
    assert.equal(await page.locator('#beta-auth-gate').evaluate(gate => gate.scrollHeight > gate.clientHeight && getComputedStyle(gate).overflowY === 'auto'), true);
    await page.locator('#beta-submit').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#beta-submit').evaluate(button => { const r=button.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===button; }), true);
    console.log('Short-screen drawer and authentication controls: PASS');

    await page.setViewportSize({width:1280,height:800});
    await start();
    await nav('situation');
    await page.locator('#view-situation.active').waitFor();
    await page.locator('#chat-message').fill('A private unsent chat');
    const requestsBeforeSwitch=chatRequests.length;
    await page.evaluate(()=>qa.silentChange('fixture-B'));
    await page.locator('#send-message').click();
    await page.waitForFunction(()=>document.querySelector('#chat-status').textContent.includes('account changed'));
    assert.equal(chatRequests.length,requestsBeforeSwitch);
    await page.evaluate(()=>qa.change('fixture-B'));
    assert.doesNotMatch(await page.locator('#chat-body').innerText(),/A private unsent chat/);
    console.log('Cancel chat when session changes before auth event: PASS');
    await page.evaluate(()=>qa.change('fixture-A'));
    await nav('situation'); await page.locator('#view-situation.active').waitFor();
    chatShouldSucceed=true;
    await page.locator('#chat-message').fill('My first conversation');
    await page.locator('#send-message').click();
    await page.locator('.chat-history-open').filter({hasText:'My first conversation'}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#new-chat').disabled);
    await page.locator('#new-chat').click();
    await page.evaluate(()=>qa.chatWriteError=true);
    await page.locator('#chat-message').fill('My second conversation');
    await page.locator('#send-message').click();
    await page.locator('#retry-chat-save').waitFor({state:'visible'});
    await page.waitForFunction(()=>!document.querySelector('#retry-chat-save').disabled);
    await page.evaluate(()=>qa.chatWriteError=false);
    await page.locator('#retry-chat-save').click();
    await page.locator('.chat-history-open').filter({hasText:'My second conversation'}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#new-chat').disabled);
    await page.locator('.chat-history-open').filter({hasText:'My first conversation'}).click();
    await page.waitForFunction(()=>document.querySelector('#chat-status').textContent.includes('Saved chat opened'));
    assert.match(await page.locator('#chat-body').innerText(),/My first conversation/);
    assert.doesNotMatch(await page.locator('#chat-body').innerText(),/My second conversation/);
    await page.locator('.chat-learning-links a').first().click();
    await page.locator('#view-lesson.active').waitFor();
    assert.match(await page.locator('#lesson-meta').innerText(),/F1.1/);
    await nav('situation'); await page.locator('#view-situation.active').waitFor();
    await page.locator('#chat-message').fill('A follow-up to the first conversation');
    await page.locator('#send-message').click();
    await page.waitForFunction(()=>document.querySelector('#chat-status').textContent.includes('Chat saved')&&!document.querySelector('#new-chat').disabled);
    assert.equal(chatRequests.at(-1).body.messages[0].content,'My first conversation');
    await page.reload(); await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    await nav('situation'); await page.locator('#view-situation.active').waitFor();
    await page.locator('.chat-history-open').filter({hasText:'My first conversation'}).click();
    await page.waitForFunction(()=>document.querySelector('#chat-body').textContent.includes('A follow-up to the first conversation'));
    assert.equal(await page.locator('.chat-learning-links a').count(),2);
    await page.evaluate(()=>qa.change('fixture-B'));
    await nav('situation'); await page.locator('#view-situation.active').waitFor();
    await page.waitForFunction(()=>document.querySelector('#chat-history-status').textContent.includes('No saved conversations'));
    assert.equal(await page.locator('.chat-history-open').count(),0);
    assert.doesNotMatch(await page.locator('#chat-body').innerText(),/My first conversation/);
    await page.evaluate(()=>qa.change('fixture-A'));
    await nav('situation'); await page.locator('#view-situation.active').waitFor();
    await page.getByRole('button',{name:'Delete chat My second conversation'}).waitFor();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Delete chat My second conversation'}).click();
    await page.getByRole('button',{name:'Delete chat My second conversation'}).waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>qa.readChats().threads.some(row=>row.title==='My second conversation')),false);
    console.log('Saved chat list, retry, reopen, continuation, reload, account isolation, delete and lesson links: PASS');
    await page.evaluate(() => {
      const saved = qa.readChats();
      saved.threads.push({id:'legacy-outline',user_id:'fixture-A',title:'Legacy chapter recommendation',updated_at:'2026-12-22T00:00:00Z'});
      saved.turns.push({id:'legacy-turn',user_id:'fixture-A',conversation_id:'legacy-outline',user_message:'Which chapter covers stakeholders?',assistant_message:'Chapter 5: Influence & Communication',sources:[],citations:[],learning_links:['path']});
      localStorage.setItem('fixture:chat-history',JSON.stringify(saved));
    });
    await page.locator('#refresh-chats').click();
    await page.locator('.chat-history-open').filter({hasText:'Legacy chapter recommendation'}).click();
    await page.getByRole('link',{name:'Open M5 · Influence & Communication'}).click();
    await page.locator('#view-lesson.active').waitFor();
    assert.match(await page.locator('#lesson-meta').innerText(), /Module M5 · Section F5\.1/i);
    await page.goto(origin + '/#learning-M7b');
    await page.reload();
    await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    await page.locator('#view-lesson.active').waitFor();
    assert.match(await page.locator('#lesson-meta').innerText(), /Module M7b · Section F7b\.1/i);
    console.log('Legacy chapter recommendation and direct chapter deep link: PASS');
    await page.goto(origin + '/rag-evaluation.html');
    await page.locator('#beta-auth-gate').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(() => typeof window.MachiavelliAuth.getSession), 'function');
    await page.locator('#run').click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Complete.'));
    assert.deepEqual(errors, []);
    console.log('Standalone retrieval evaluation and uncaught browser errors: PASS');
    await context.close();
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
