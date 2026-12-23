(() => {
  const gate = document.createElement('section');
  gate.id = 'beta-auth-gate';
  gate.innerHTML = '<div class="beta-auth-card"><div class="beta-mark">M</div><p class="beta-kicker">MACHIAVELLI PRIVATE BETA</p><h1 id="beta-title">Your private coaching space</h1><p id="beta-copy">Sign in or create an account to continue. Journal widgets are saved to your account.</p><form id="beta-form"><label>Email<input id="beta-email" type="email" autocomplete="email" required></label><label>Password<input id="beta-password" type="password" autocomplete="current-password" minlength="8" required></label><button class="button" id="beta-submit" type="submit">Sign in</button></form><button class="text-btn" id="beta-toggle" type="button">New here? Create an account</button><p id="beta-status" role="status" aria-live="polite"></p></div>';
  const style = document.createElement('style');
  style.textContent = '#beta-auth-gate{position:fixed;inset:0;z-index:1000;background:rgba(245,247,246,.98);display:grid;align-items:safe center;justify-items:center;overflow-y:auto;padding:20px}#beta-auth-gate[hidden]{display:none}.beta-auth-card{width:min(100%,440px);background:#fff;border:1px solid #e3eae7;border-radius:22px;padding:32px;box-shadow:0 18px 48px rgba(26,49,41,.12)}.beta-mark{width:42px;height:42px;border-radius:13px;background:#176b56;color:#d9f37a;display:grid;place-items:center;font-weight:800}.beta-kicker{margin-top:20px!important;color:#176b56;font-size:11px;font-weight:800;letter-spacing:1px}.beta-auth-card h1{font-size:30px;margin:7px 0}.beta-auth-card #beta-copy{color:#6a7a75;margin-bottom:22px}.beta-auth-card label{display:block;font-size:12px;font-weight:700;margin:12px 0}.beta-auth-card input{display:block;width:100%;margin-top:6px;padding:11px;border:1px solid #dce5e0;border-radius:10px}.beta-auth-card #beta-submit{width:100%;margin-top:8px}.beta-auth-card #beta-status{min-height:20px;margin-top:14px;color:#9d5148;font-size:13px}@media(max-width:600px){.beta-auth-card{padding:24px}}';
  document.head.append(style);
  document.body.append(gate);
  const $ = (s) => document.querySelector(s);
  const form = $('#beta-form'), status = $('#beta-status'), submit = $('#beta-submit'), toggle = $('#beta-toggle');
  let client, user, signUpMode = false, generation = 0, journalRevision = 0, authRevision = 0;
  let journalRows = [], clientLoad = null;
  const pendingWidgets = new Set(), widgetIds = new Map(), pendingRemovals = new Set();
  const setStatus = (message, error = false) => { status.textContent = message; status.style.color = error ? '#9d5148' : '#176b56'; };
  const workspace = $('.app'), chatDrawer = $('#velli-drawer');
  const protectedContent = [workspace || $('#evaluation-workspace'), chatDrawer].filter(Boolean);
  const setInert = value => protectedContent.forEach(element => { element.inert = value; });
  setInert(true);
  const showGate = (message = '') => { setInert(true); gate.hidden = false; setStatus(message); };
  const hideGate = () => { setInert(false); gate.hidden = true; };
  window.MachiavelliAuth = Object.freeze({
    async getSession() {
      if (!client) return null;
      const { data, error } = await client.auth.getSession();
      if (error || !data.session) return null;
      return { userId: data.session.user.id, accessToken: data.session.access_token };
    },
    async getWorkplaceProfile(userId) {
      if (!client || user?.id !== userId) throw new Error('Sign in to view your workplace context.');
      const { data, error } = await client.from('workplace_profiles')
        .select('workplace_context,onboarding_seen,revision').eq('user_id', userId).maybeSingle();
      if (error) throw new Error('Could not load your workplace context.');
      return data;
    },
    async saveWorkplaceProfile(userId, context, expectedRevision) {
      if (!client || user?.id !== userId) throw new Error('Sign in to save your workplace context.');
      const table = client.from('workplace_profiles');
      const values = { workplace_context: context, onboarding_seen: true };
      // Postgres checks the revision in the same transaction as the write.
      const { data, error } = expectedRevision === null
        ? await table.insert({ user_id: userId, ...values }).select('revision').single()
        : await table.update(values).eq('user_id', userId).eq('revision', expectedRevision).select('revision').maybeSingle();
      if (error?.code === '23505' || (!error && !data)) {
        throw Object.assign(new Error('Workplace context changed elsewhere.'), { code: 'PROFILE_CONFLICT' });
      }
      if (error || !Number.isSafeInteger(data?.revision)) throw new Error('Could not save your workplace context. Please try again.');
      return data.revision;
    },
    async listChats(owner) {
      if (!client || user?.id !== owner) throw new Error('Sign in to view saved chats.');
      return readChatRows(() => client.from('chat_conversations').select('id,title,updated_at').eq('user_id', owner).order('updated_at', {ascending:false}).order('id'));
    },
    async readChat(owner, id) {
      if (!client || user?.id !== owner) throw new Error('Sign in to view saved chats.');
      return readChatRows(() => client.from('chat_turns').select('id,user_message,assistant_message,sources,citations,learning_links').eq('user_id', owner).eq('conversation_id', id).order('ordinal'));
    },
    async appendChat(owner, id, create, title, turn) {
      if (!client || user?.id !== owner) throw new Error('Sign in to save your chat.');
      const {error} = await client.rpc('append_chat_turn', {
        p_owner:owner, p_conversation:id, p_turn:turn.id, p_create:create, p_title:title, p_user:turn.user_message,
        p_assistant:turn.assistant_message, p_sources:turn.sources, p_citations:turn.citations, p_learning_links:turn.learning_links
      });
      if (error) throw new Error('Could not save chat history.');
    },
    async deleteChat(owner, id) {
      if (!client || user?.id !== owner) throw new Error('Sign in to delete saved chats.');
      const {error} = await client.from('chat_conversations').delete().eq('id', id).eq('user_id', owner);
      if (error) throw new Error('Could not delete this chat.');
    },
    refreshJournal: () => loadWidgets(),
    requireSignIn: () => showGate(workspace ? 'Please sign in to chat with Velli.' : 'Please sign in to run the retrieval checks.')
  });
  async function readChatRows(query) {
    const rows = [];
    for (let offset = 0;; offset += 100) {
      const {data, error} = await query().range(offset, offset + 99);
      if (error || !Array.isArray(data)) throw new Error('Could not load chat history.');
      rows.push(...data);
      if (data.length < 100) return rows;
    }
  }
  function showSetup() { $('#beta-title').textContent = 'Beta setup is not finished'; $('#beta-copy').textContent = 'Add your Supabase project URL and anon key in supabase/config.js, then run supabase/schema.sql in the Supabase SQL Editor.'; form.hidden = true; toggle.hidden = true; showGate(''); }
  function setUser(userData) {
    const previousId = user?.id || null;
    user = userData || null;
    if (previousId !== (user?.id || null)) {
      generation++; journalRevision++;
      pendingWidgets.clear(); widgetIds.clear(); pendingRemovals.clear(); journalRows = [];
      if ($('#journal-widgets')) $('#journal-widgets').replaceChildren();
      for (const id of ['widget-title', 'widget-body']) if ($(`#${id}`)) $(`#${id}`).value = '';
      for (const id of ['create-widget', 'export-reflection', 'export-apply']) if ($(`#${id}`)) $(`#${id}`).disabled = false;
      if ($('#widget-kind')) $('#widget-kind').value = 'Note';
      $('#beta-password').value = '';
      window.dispatchEvent(new CustomEvent('machiavelli:auth', { detail: { userId: user?.id || null } }));
    }
    if (!workspace) { if (user) hideGate(); else showGate(); return; }
    const email = user?.email || '';
    const initials = email ? email.slice(0, 2).toUpperCase() : 'CW';
    $('.user strong').textContent = email || 'Your workspace';
    $('.user small').textContent = user ? 'Private beta account' : 'Personal coaching';
    $('.user').title = email || 'Your account';
    $('.user .avatar').textContent = initials;
    $('.mobile-account').textContent = initials;
    $('#account-avatar').textContent = initials;
    $('#account-email').textContent = email || (user ? 'Unavailable' : '');
    $('#account-verification').textContent = user ? (user.email_confirmed_at ? 'Verified' : 'Pending') : '';
    $('#account-created').textContent = user?.created_at
      ? new Date(user.created_at).toLocaleDateString(undefined, { dateStyle: 'medium' })
      : '';
    $('#account-status').textContent = '';
    if (!user) { showGate(); return; }
    hideGate();
    loadWidgets();
  }
  $('#beta-signout')?.addEventListener('click', async () => {
    const button = $('#beta-signout');
    button.disabled = true;
    $('#account-status').textContent = '';
    try {
      const { error } = await client.auth.signOut();
      if (error) $('#account-status').textContent = 'Could not sign out. Please try again.';
    } catch {
      $('#account-status').textContent = 'Could not sign out. Please try again.';
    } finally {
      button.disabled = false;
    }
  });
  function addText(parent, tag, text, className) { const el = document.createElement(tag); el.textContent = text || ''; if (className) el.className = className; parent.append(el); return el; }
  async function loadWidgets() {
    const list = $('#journal-widgets'); if (!list || !client || !user) return;
    const owner = user.id, accountGeneration = generation, readRevision = ++journalRevision;
    let data, error;
    try {
      ({ data, error } = await client.from('journal_widgets').select('id,type,title,content,created_at').eq('user_id', owner).order('created_at', {ascending:false}));
    } catch { error = true; }
    if (accountGeneration !== generation || readRevision !== journalRevision) return;
    if (error) {
      if (!list.children.length) addText(list, 'div', 'Could not load your journal. Please try again.', 'empty-journal');
      else toast('Could not refresh your Journal.');
      return;
    }
    journalRows = data || [];
    renderWidgets();
  }
  function renderWidgets() {
    const list = $('#journal-widgets');
    if (!list || !user) return;
    const owner = user.id, accountGeneration = generation;
    list.replaceChildren();
    if (!journalRows.length) { addText(list, 'div', 'Your private scratchpad is empty. Export a Reflection or Apply widget, or create a note above.', 'empty-journal'); return; }
    journalRows.forEach(widget => {
      const card = document.createElement('article'); card.className = 'journal-widget';
      const head = document.createElement('div'); head.className = 'widget-head';
      addText(head, 'span', widget.type, 'widget-type ' + String(widget.type || 'Note').toLowerCase());
      const time = addText(head, 'time', new Date(widget.created_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})); time.dateTime = widget.created_at;
      const remove = addText(head, 'button', 'Remove', 'widget-remove'); remove.type = 'button'; remove.setAttribute('aria-label', 'Remove ' + (widget.title || 'widget'));
      remove.disabled = pendingRemovals.has(widget.id);
      remove.addEventListener('click', async () => {
        if (generation !== accountGeneration || pendingRemovals.has(widget.id)) return;
        pendingRemovals.add(widget.id);
        remove.disabled = true;
        try {
          const {error} = await client.from('journal_widgets').delete().eq('id',widget.id).eq('user_id',owner);
          if (accountGeneration !== generation) return;
          if (error) throw error;
          journalRevision++;
          journalRows = journalRows.filter(row => row.id !== widget.id);
          renderWidgets();
          toast('Widget removed from your Journal.');
          await loadWidgets();
        } catch { if (accountGeneration === generation) toast('Could not remove this widget.'); }
        finally {
          if (accountGeneration === generation) {
            pendingRemovals.delete(widget.id);
            if (remove.isConnected) remove.disabled = false;
            else if (journalRows.some(row => row.id === widget.id)) renderWidgets();
          }
        }
      });
      card.append(head); addText(card, 'h3', widget.title || 'Untitled widget'); addText(card, 'div', widget.content, 'widget-content'); list.append(card);
    });
  }
  async function saveWidget(type, title, fields, owner, accountGeneration) {
    const content = fields.filter(([,value]) => String(value || '').trim()).map(([label,value]) => label + '\n' + String(value).trim()).join('\n\n');
    if (!content) { toast('Add a note before saving this widget.'); return false; }
    const fingerprint = JSON.stringify([type, title, content]);
    if (!widgetIds.has(fingerprint)) widgetIds.set(fingerprint, crypto.randomUUID());
    const id = widgetIds.get(fingerprint);
    try {
      const {error} = await client.from('journal_widgets').upsert({id,user_id:owner,type,title,content}, {onConflict:'id', ignoreDuplicates:true});
      if (accountGeneration !== generation) return false;
      if (error) throw error;
      widgetIds.delete(fingerprint);
      journalRevision++;
      if (!journalRows.some(row => row.id === id)) journalRows.unshift({id, type, title, content, created_at: new Date().toISOString()});
      renderWidgets();
      toast(type + ' widget added to your Journal.');
      await loadWidgets();
      if (accountGeneration !== generation) return false;
      return true;
    } catch {
      if (accountGeneration === generation) toast('Could not save this widget. Please try again.');
      return false;
    }
  }
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('#create-widget,#export-reflection,#export-apply');
    if (!button) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!user) { showGate(); return; }
    if (pendingWidgets.has(button.id)) return;
    const owner = user.id, accountGeneration = generation;
    pendingWidgets.add(button.id); button.disabled = true;
    try {
      if (button.id === 'create-widget') {
        const rawTitle = $('#widget-title').value, rawBody = $('#widget-body').value, kind = $('#widget-kind').value;
        if (!rawTitle.trim() || !rawBody.trim()) { toast('Add a title and note to create a widget.'); return; }
        const saved = await saveWidget(kind,rawTitle.trim(),[['Note',rawBody]],owner,accountGeneration);
        if (saved && accountGeneration === generation && $('#widget-title').value === rawTitle && $('#widget-body').value === rawBody && $('#widget-kind').value === kind) {
          $('#widget-title').value=''; $('#widget-body').value='';
        }
      } else if (button.id === 'export-reflection') {
        const situation=$('#reflect-situation').value, reaction=$('#reflect-reaction').value, review=$('#reflect-review').value;
        if (!situation.trim() || !reaction.trim()) { toast('Add the situation and how you responded before exporting.'); return; }
        await saveWidget('Reflect',window.MachiavelliLearning.widgetTitle('Reflect'),[['Recent situation',situation],['How I responded',reaction],['What I noticed / would try differently',review]],owner,accountGeneration);
      } else {
        await saveWidget('Apply',window.MachiavelliLearning.widgetTitle('Apply'),[['Action this week',$('#action').value],['When',$('#when').value],['What I want to learn',$('#success').value]],owner,accountGeneration);
      }
    } finally {
      if (accountGeneration === generation) { pendingWidgets.delete(button.id); button.disabled = false; }
    }
  }, true);
  toggle.addEventListener('click', () => { signUpMode=!signUpMode; $('#beta-title').textContent=signUpMode?'Create your beta account':'Your private coaching space'; $('#beta-copy').textContent=signUpMode?'Use your email to create a private account. You may need to confirm it from your inbox.':'Sign in or create an account to continue. Journal widgets are saved to your account.'; submit.textContent=signUpMode?'Create account':'Sign in'; toggle.textContent=signUpMode?'Already have an account? Sign in':'New here? Create an account'; $('#beta-password').autocomplete=signUpMode?'new-password':'current-password'; setStatus(''); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); if (submit.disabled) return;
    const creating = signUpMode;
    submit.disabled = toggle.disabled = true; setStatus(creating?'Creating account…':'Signing in…');
    const email=$('#beta-email').value.trim(), password=$('#beta-password').value;
    try {
      await ensureClient();
      const submittedAuthRevision = authRevision;
      const result = creating ? await client.auth.signUp({email,password,options:{emailRedirectTo:location.origin}}) : await client.auth.signInWithPassword({email,password});
      if (result.error) { setStatus(result.error.message,true); return; }
      if (creating && !result.data.session) { setStatus('Account created. Check your email to confirm, then come back to sign in.'); return; }
      if (result.data.session && authRevision === submittedAuthRevision) {
        authRevision++;
        setUser(result.data.session.user);
      }
      setStatus('');
    } catch { setStatus('Could not connect. Check your internet connection and try again.', true); }
    finally { submit.disabled = toggle.disabled = false; }
  });
  function ensureClient() {
    if (client) return Promise.resolve(client);
    if (clientLoad) return clientLoad;
    const url = window.MACHIAVELLI_SUPABASE_URL, key = window.MACHIAVELLI_SUPABASE_ANON_KEY;
    if (!url || !key) { showSetup(); return Promise.reject(new Error('Beta setup is incomplete')); }
    clientLoad = new Promise((resolve, reject) => {
      const sdk = document.createElement('script');
      sdk.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      sdk.onload = () => {
        const initialRevision = authRevision;
        try {
          const connected = window.supabase.createClient(url, key);
          connected.auth.onAuthStateChange((_event, session) => {
            authRevision++;
            setUser(session?.user);
          });
          client = connected;
          resolve(connected);
          connected.auth.getSession().then(({data, error}) => {
            if (error) throw error;
            if (authRevision === initialRevision) setUser(data.session?.user);
          }).catch(() => {
            if (!user && authRevision === initialRevision && !submit.disabled) showGate('Could not connect to Supabase. Check the network and try signing in again.');
          });
        } catch (error) { sdk.remove(); reject(error); }
      };
      sdk.onerror = () => { sdk.remove(); reject(new Error('Could not load the Supabase client')); };
      document.head.append(sdk);
    }).finally(() => { clientLoad = null; });
    return clientLoad;
  }
  function init() {
    ensureClient().catch(() => {
      if (!client && !form.hidden) showGate('Could not load the Supabase client. Check the network and try again.');
    });
  }
  init();
})();
