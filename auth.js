(() => {
  const gate = document.createElement('section');
  gate.id = 'beta-auth-gate';
  gate.innerHTML = '<div class="beta-auth-card"><div class="beta-mark">M</div><p class="beta-kicker">MACHIAVELLI PRIVATE BETA</p><h1 id="beta-title">Your private coaching space</h1><p id="beta-copy">Sign in or create an account to continue. Journal widgets are saved to your account.</p><form id="beta-form"><label>Email<input id="beta-email" type="email" autocomplete="email" required></label><label>Password<input id="beta-password" type="password" autocomplete="current-password" minlength="8" required></label><button class="button" id="beta-submit" type="submit">Sign in</button></form><button class="text-btn" id="beta-toggle" type="button">New here? Create an account</button><p id="beta-status" role="status" aria-live="polite"></p></div>';
  const style = document.createElement('style');
  style.textContent = '#beta-auth-gate{position:fixed;inset:0;z-index:1000;background:rgba(245,247,246,.98);display:grid;place-items:center;padding:20px}#beta-auth-gate[hidden]{display:none}.beta-auth-card{width:min(100%,440px);background:#fff;border:1px solid #e3eae7;border-radius:22px;padding:32px;box-shadow:0 18px 48px rgba(26,49,41,.12)}.beta-mark{width:42px;height:42px;border-radius:13px;background:#176b56;color:#d9f37a;display:grid;place-items:center;font-weight:800}.beta-kicker{margin-top:20px!important;color:#176b56;font-size:11px;font-weight:800;letter-spacing:1px}.beta-auth-card h1{font-size:30px;margin:7px 0}.beta-auth-card #beta-copy{color:#6a7a75;margin-bottom:22px}.beta-auth-card label{display:block;font-size:12px;font-weight:700;margin:12px 0}.beta-auth-card input{display:block;width:100%;margin-top:6px;padding:11px;border:1px solid #dce5e0;border-radius:10px}.beta-auth-card #beta-submit{width:100%;margin-top:8px}.beta-auth-card #beta-status{min-height:20px;margin-top:14px;color:#9d5148;font-size:13px}@media(max-width:600px){.beta-auth-card{padding:24px}}';
  document.head.append(style);
  document.body.append(gate);
  const $ = (s) => document.querySelector(s);
  const form = $('#beta-form'), status = $('#beta-status'), submit = $('#beta-submit'), toggle = $('#beta-toggle');
  let client, user, signUpMode = false;
  const setStatus = (message, error = false) => { status.textContent = message; status.style.color = error ? '#9d5148' : '#176b56'; };
  const workspace = $('.app'), chatDrawer = $('#velli-drawer');
  workspace.inert = true;
  const showGate = (message = '') => { workspace.inert = true; chatDrawer.inert = true; gate.hidden = false; setStatus(message); };
  const hideGate = () => { workspace.inert = false; chatDrawer.inert = false; gate.hidden = true; };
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
        .select('workplace_context,onboarding_seen').eq('user_id', userId).maybeSingle();
      if (error) throw new Error('Could not load your workplace context.');
      return data;
    },
    async saveWorkplaceProfile(userId, context) {
      if (!client || user?.id !== userId) throw new Error('Sign in to save your workplace context.');
      const { error } = await client.from('workplace_profiles').upsert({
        user_id: userId, workplace_context: context, onboarding_seen: true
      }, { onConflict: 'user_id' });
      if (error) throw new Error('Could not save your workplace context. Please try again.');
    },
    requireSignIn: () => showGate('Please sign in to chat with Velli.')
  });
  function showSetup() { $('#beta-title').textContent = 'Beta setup is not finished'; $('#beta-copy').textContent = 'Add your Supabase project URL and anon key in supabase/config.js, then run supabase/schema.sql in the Supabase SQL Editor.'; form.hidden = true; toggle.hidden = true; showGate(''); }
  function setUser(userData) {
    const previousId = user?.id || null;
    user = userData || null;
    if (previousId !== (user?.id || null)) window.dispatchEvent(new CustomEvent('machiavelli:auth', { detail: { userId: user?.id || null } }));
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
  $('#beta-signout').addEventListener('click', async () => {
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
    const { data, error } = await client.from('journal_widgets').select('id,type,title,content,created_at').order('created_at', {ascending:false});
    list.replaceChildren();
    if (error) { addText(list, 'div', 'Could not load your journal. Check that the Supabase schema has been installed.', 'empty-journal'); return; }
    if (!data || !data.length) { addText(list, 'div', 'Your private scratchpad is empty. Export a Reflection or Apply widget, or create a note above.', 'empty-journal'); return; }
    data.forEach(widget => {
      const card = document.createElement('article'); card.className = 'journal-widget';
      const head = document.createElement('div'); head.className = 'widget-head';
      addText(head, 'span', widget.type, 'widget-type ' + String(widget.type || 'Note').toLowerCase());
      const time = addText(head, 'time', new Date(widget.created_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})); time.dateTime = widget.created_at;
      const remove = addText(head, 'button', 'Remove', 'widget-remove'); remove.type = 'button'; remove.setAttribute('aria-label', 'Remove ' + (widget.title || 'widget'));
      remove.addEventListener('click', async () => { const {error} = await client.from('journal_widgets').delete().eq('id',widget.id).eq('user_id',user.id); if (error) toast('Could not remove this widget.'); else { toast('Widget removed from your Journal.'); loadWidgets(); } });
      card.append(head); addText(card, 'h3', widget.title || 'Untitled widget'); addText(card, 'div', widget.content, 'widget-content'); list.append(card);
    });
  }
  async function saveWidget(type, title, fields) {
    const content = fields.filter(([,value]) => String(value || '').trim()).map(([label,value]) => label + '\n' + String(value).trim()).join('\n\n');
    if (!content) { toast('Add a note before saving this widget.'); return; }
    const {error} = await client.from('journal_widgets').insert({user_id:user.id,type,title,content});
    if (error) { toast('Could not save this widget. Please try again.'); return; }
    await loadWidgets(); toast(type + ' widget added to your Journal.');
  }
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('#create-widget,#export-reflection,#export-apply');
    if (!button) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!user) { showGate(); return; }
    if (button.id === 'create-widget') {
      const title = $('#widget-title').value.trim(), body = $('#widget-body').value.trim();
      if (!title || !body) { toast('Add a title and note to create a widget.'); return; }
      await saveWidget($('#widget-kind').value,title,[['Note',body]]);
      $('#widget-title').value=''; $('#widget-body').value='';
    } else if (button.id === 'export-reflection') {
      const situation=$('#reflect-situation').value, reaction=$('#reflect-reaction').value, review=$('#reflect-review').value;
      if (!situation.trim() || !reaction.trim()) { toast('Add the situation and how you responded before exporting.'); return; }
      await saveWidget('Reflect',window.MachiavelliLearning.widgetTitle('Reflect'),[['Recent situation',situation],['How I responded',reaction],['What I noticed / would try differently',review]]);
    } else {
      await saveWidget('Apply',window.MachiavelliLearning.widgetTitle('Apply'),[['Action this week',$('#action').value],['When',$('#when').value],['What I want to learn',$('#success').value]]);
    }
  }, true);
  toggle.addEventListener('click', () => { signUpMode=!signUpMode; $('#beta-title').textContent=signUpMode?'Create your beta account':'Your private coaching space'; $('#beta-copy').textContent=signUpMode?'Use your email to create a private account. You may need to confirm it from your inbox.':'Sign in or create an account to continue. Journal widgets are saved to your account.'; submit.textContent=signUpMode?'Create account':'Sign in'; toggle.textContent=signUpMode?'Already have an account? Sign in':'New here? Create an account'; $('#beta-password').autocomplete=signUpMode?'new-password':'current-password'; setStatus(''); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); if (!client) return;
    submit.disabled=true; setStatus(signUpMode?'Creating account…':'Signing in…');
    const email=$('#beta-email').value.trim(), password=$('#beta-password').value;
    const result = signUpMode ? await client.auth.signUp({email,password,options:{emailRedirectTo:location.origin}}) : await client.auth.signInWithPassword({email,password});
    submit.disabled=false;
    if (result.error) { setStatus(result.error.message,true); return; }
    if (signUpMode && !result.data.session) { setStatus('Account created. Check your email to confirm, then come back to sign in.'); return; }
    setStatus('');
  });
  async function init() {
    const url=window.MACHIAVELLI_SUPABASE_URL, key=window.MACHIAVELLI_SUPABASE_ANON_KEY;
    if (!url || !key) { showSetup(); return; }
    const sdk=document.createElement('script'); sdk.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    sdk.onload=async () => {
      try { client=window.supabase.createClient(url,key); const {data}=await client.auth.getSession(); setUser(data.session?.user); client.auth.onAuthStateChange((_event,session)=>setUser(session?.user)); }
      catch(error) { showGate('Could not connect to Supabase: '+error.message); }
    };
    sdk.onerror=()=>showGate('Could not load the Supabase client. Check the network and try again.'); document.head.append(sdk);
  }
  init();
})();
