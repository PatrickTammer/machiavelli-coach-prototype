import { WORKPLACE_CONTEXT_FIELDS, WORKPLACE_CONTEXT_FIELD_LIMIT, normalizeWorkplaceContext } from './lib/workplace-context.js';

const $ = id => document.getElementById(id);
const forms = [$('onboarding-context-form'), $('account-context-form')];
let userId = null;
let context = {};
let seen = false;
let loaded = false;
let loading = Promise.resolve();
let revision = 0;

for (const form of forms) {
  const fields = form.querySelector('.profile-fields');
  for (const definition of WORKPLACE_CONTEXT_FIELDS) {
    const label = document.createElement('label');
    label.textContent = definition.label;
    const input = document.createElement('textarea');
    input.name = definition.key;
    input.rows = 2;
    input.maxLength = WORKPLACE_CONTEXT_FIELD_LIMIT;
    input.placeholder = definition.placeholder;
    input.autocomplete = 'off';
    label.append(input);
    fields.append(label);
  }
}

function updateForms() {
  for (const form of forms) {
    for (const input of form.querySelectorAll('textarea')) input.value = context[input.name] || '';
  }
}

function status(form, message) {
  form.querySelector('.form-status').textContent = message;
}

function setBusy(form, busy) {
  for (const element of form.querySelectorAll('textarea, button')) element.disabled = busy;
}

function setAccount(id) {
  if (id === userId) return;
  userId = id;
  const generation = ++revision;
  context = {};
  seen = false;
  loaded = false;
  updateForms();
  for (const form of forms) {
    status(form, '');
    setBusy(form, Boolean(id));
  }
  loading = id ? (async () => {
    try {
      const saved = await window.MachiavelliAuth.getWorkplaceProfile(id);
      if (generation !== revision) return;
      context = normalizeWorkplaceContext(saved?.workplace_context);
      seen = Boolean(saved?.onboarding_seen) || Object.keys(context).length > 0;
      loaded = true;
      updateForms();
    } catch {
      if (generation === revision) status(forms[1], 'Could not load your workplace context. You can still use coaching.');
    } finally {
      if (generation === revision) for (const form of forms) setBusy(form, false);
    }
  })() : Promise.resolve();
}

async function save(form, nextContext, continueToChat) {
  const id = userId;
  const generation = revision;
  const navigation = window.MachiavelliNavigation.revision();
  setBusy(form, true);
  status(form, 'Saving...');
  try {
    await window.MachiavelliAuth.saveWorkplaceProfile(id, nextContext);
    if (generation !== revision) return;
    context = nextContext;
    seen = loaded = true;
    updateForms();
    status(form, nextContext && Object.keys(nextContext).length ? 'Workplace context saved.' : 'Workplace context cleared.');
    if (continueToChat && navigation === window.MachiavelliNavigation.revision()) showView('situation');
  } catch {
    if (generation === revision) status(form, 'Could not save your workplace context. Please try again.');
  } finally {
    if (generation === revision) setBusy(form, false);
  }
}

for (const form of forms) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const entered = Object.fromEntries(new FormData(form));
    save(form, normalizeWorkplaceContext(entered), form.id === 'onboarding-context-form');
  });
}

$('clear-context').addEventListener('click', () => save(forms[1], {}, false));
$('skip-context').addEventListener('click', async () => {
  const generation = revision;
  const navigation = window.MachiavelliNavigation.revision();
  seen = true;
  if (loaded) {
    // Persist the decision only when the saved document was successfully retrieved.
    setBusy(forms[0], true);
    try { await window.MachiavelliAuth.saveWorkplaceProfile(userId, context); }
    catch { /* A failed optional save must not prevent coaching. */ }
    finally { if (generation === revision) setBusy(forms[0], false); }
  }
  if (generation === revision && navigation === window.MachiavelliNavigation.revision()) showView('situation');
});

window.MachiavelliProfile = Object.freeze({
  async openSituation() {
    const generation = revision;
    const navigation = window.MachiavelliNavigation.revision();
    await loading;
    if (generation !== revision || navigation !== window.MachiavelliNavigation.revision()) return;
    if (seen) showView('situation');
    else {
      updateForms();
      status(forms[0], '');
      showView('workplace-context');
    }
  }
});

window.addEventListener('machiavelli:auth', event => setAccount(event.detail.userId));
window.MachiavelliAuth.getSession().then(session => setAccount(session?.userId || null)).catch(() => {});
