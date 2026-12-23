import { WORKPLACE_CONTEXT_FIELDS, WORKPLACE_CONTEXT_FIELD_LIMIT, normalizeWorkplaceContext } from './lib/workplace-context.js';

const $ = id => document.getElementById(id);
const forms = [$('onboarding-context-form'), $('account-context-form')];
let userId = null;
let context = {};
let seen = false;
let loaded = false;
let profileLoading = false;
let profileVersion = null;
let loading = Promise.resolve();
let revision = 0;
let draftRevision = 0;
const fieldRevisions = new Map();
const pendingSaves = new Map();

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
    input.addEventListener('input', () => {
      fieldRevisions.set(definition.key, ++draftRevision);
      for (const other of forms) {
        if (other !== form) other.elements[definition.key].value = input.value;
      }
    });
    label.append(input);
    fields.append(label);
  }
}

function updateForms(values = context) {
  for (const form of forms) {
    for (const input of form.querySelectorAll('textarea')) input.value = values[input.name] || '';
  }
}

function status(message) {
  for (const form of forms) form.querySelector('.form-status').textContent = message;
}

function updateControls() {
  for (const form of forms) {
    for (const input of form.querySelectorAll('textarea')) input.disabled = profileLoading || !userId;
    for (const button of form.querySelectorAll('button')) button.disabled = profileLoading || !userId || pendingSaves.has(userId);
  }
}

function setAccount(id) {
  if (id === userId) return;
  userId = id;
  const generation = ++revision;
  context = {};
  profileVersion = null;
  draftRevision = 0;
  fieldRevisions.clear();
  seen = false;
  loaded = false;
  profileLoading = Boolean(id);
  updateForms();
  status('');
  updateControls();
  loading = id ? (async () => {
    try {
      // Returning to an account while its previous request is settling must load
      // the resulting saved value, rather than a stale pre-save snapshot.
      await pendingSaves.get(id)?.catch(() => {});
      if (generation !== revision) return;
      const saved = await window.MachiavelliAuth.getWorkplaceProfile(id);
      if (generation !== revision) return;
      context = normalizeWorkplaceContext(saved?.workplace_context);
      profileVersion = saved?.revision ?? null;
      seen = Boolean(saved?.onboarding_seen) || Object.keys(context).length > 0;
      loaded = true;
      updateForms();
    } catch {
      if (generation === revision) status('Could not load your workplace context. You can still use coaching.');
    } finally {
      if (generation === revision) {
        profileLoading = false;
        updateControls();
      }
    }
  })() : Promise.resolve();
}

async function refreshConflict(id, generation) {
  try {
    const saved = await window.MachiavelliAuth.getWorkplaceProfile(id);
    if (generation !== revision) return;
    const latest = normalizeWorkplaceContext(saved?.workplace_context);
    const currentDraft = Object.fromEntries(new FormData(forms[1]));
    // Bring in changes from other sessions only for fields the user has not
    // changed relative to the last saved version in this session.
    for (const { key } of WORKPLACE_CONTEXT_FIELDS) {
      if ((currentDraft[key] || '') === (context[key] || '')) currentDraft[key] = latest[key] || '';
    }
    context = latest;
    profileVersion = saved?.revision ?? null;
    loaded = true;
    seen = seen || Boolean(saved?.onboarding_seen) || Object.keys(context).length > 0;
    updateForms(currentDraft);
    status('Workplace context changed in another session. Your edits are kept. Review them before saving again.');
  } catch {
    if (generation === revision) status('Workplace context changed in another session. Your edits are kept. Try saving again to refresh.');
  }
}

async function save(nextContext, continueToChat, skip = false, clear = false) {
  const id = userId;
  if (!id || profileLoading || pendingSaves.has(id)) return;
  const generation = revision;
  const navigation = window.MachiavelliNavigation.revision();
  const submittedDraft = draftRevision;
  const expectedRevision = profileVersion;
  const operation = Promise.resolve().then(() => window.MachiavelliAuth.saveWorkplaceProfile(id, nextContext, expectedRevision));
  pendingSaves.set(id, operation);
  updateControls();
  status('Saving...');
  try {
    const savedVersion = await operation;
    if (generation !== revision) return;
    context = nextContext;
    profileVersion = savedVersion;
    seen = loaded = true;
    const unchanged = submittedDraft === draftRevision;
    if (clear && !unchanged) {
      const draft = Object.fromEntries(new FormData(forms[1]));
      const newerFields = Object.fromEntries(Object.entries(draft).filter(([key]) => fieldRevisions.get(key) > submittedDraft));
      updateForms(newerFields);
    } else if (!skip && unchanged) updateForms();
    status(skip ? 'Workplace context step skipped.' : unchanged
      ? (Object.keys(nextContext).length ? 'Workplace context saved.' : 'Workplace context cleared.')
      : 'Workplace context saved. You have newer edits to save.');
    if (continueToChat && (skip || unchanged) && navigation === window.MachiavelliNavigation.revision()) showView('situation');
  } catch (error) {
    if (generation !== revision) return;
    if (error.code === 'PROFILE_CONFLICT') await refreshConflict(id, generation);
    else status('Could not save your workplace context. Please try again.');
    if (skip && generation === revision && navigation === window.MachiavelliNavigation.revision()) showView('situation');
  } finally {
    if (pendingSaves.get(id) === operation) pendingSaves.delete(id);
    if (userId === id) updateControls();
  }
}

for (const form of forms) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const entered = Object.fromEntries(new FormData(form));
    save(normalizeWorkplaceContext(entered), form.id === 'onboarding-context-form');
  });
}

$('clear-context').addEventListener('click', () => save({}, false, false, true));
$('skip-context').addEventListener('click', async () => {
  if (profileLoading || pendingSaves.has(userId)) return;
  const generation = revision;
  const navigation = window.MachiavelliNavigation.revision();
  seen = true;
  if (loaded) {
    // Persist the decision only when the saved document was successfully retrieved.
    await save(context, true, true);
    return;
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
      showView('workplace-context');
    }
  }
});

window.addEventListener('machiavelli:auth', event => setAccount(event.detail.userId));
const initialRevision = revision;
window.MachiavelliAuth.getSession().then(session => {
  if (initialRevision === revision) setAccount(session?.userId || null);
}).catch(() => {});
