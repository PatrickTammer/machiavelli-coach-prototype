import { curriculumCodesFromText } from './lib/learning-link-codes.js';
import { readChatReply } from './chat-stream.js';
import { createVoiceInput } from './voice-input.js';
import { chatContext, MAX_USER_MESSAGE_CHARS } from './lib/chat-context.js';

const body = document.getElementById('chat-body');
const input = document.getElementById('chat-message');
const send = document.getElementById('send-message');
const prompts = document.getElementById('quick-prompts');
const status = document.getElementById('chat-status');
const initialMessages = body.cloneNode(true);
const savedList = document.getElementById('chat-history-list');
const savedStatus = document.getElementById('chat-history-status');
const retrySave = document.getElementById('retry-chat-save');
const newChat = document.getElementById('new-chat');
let history = [], userId = null, pending = null, revision = 0;
let conversationId = null, conversationTitle = '', conversationCreated = false;
let unsavedTurns = [], savedChats = [], listRevision = 0, saving = false, opening = false, deleting = false;
const voice = createVoiceInput({
  button: document.getElementById('voice-message'), input, status,
  getSession: () => window.MachiavelliAuth?.getSession(), getUserId: () => userId,
  requireSignIn: () => window.MachiavelliAuth?.requireSignIn(), onBusyChange: syncControls
});

function syncControls() {
  const busy = Boolean(pending) || saving || opening || deleting;
  send.disabled = busy || voice.active;
  prompts.querySelectorAll('button').forEach(button => { button.disabled = busy || voice.active; });
  newChat.disabled = busy;
  retrySave.hidden = !unsavedTurns.length;
  retrySave.disabled = busy;
  for (const button of savedList.querySelectorAll('button')) button.disabled = busy;
  voice.setChatBusy(busy);
}

function message(text, who = 'coach') {
  const row = document.createElement('div');
  row.className = 'msg' + (who === 'user' ? ' user-msg' : '');
  if (who === 'coach') {
    const avatar = document.createElement('div'); avatar.className = 'coach-avatar chat-avatar';
    const image = document.createElement('img'); image.src = './assets/machiavelli-prince.png'; image.alt = '';
    avatar.append(image); row.append(avatar);
  }
  const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = text;
  row.append(bubble); body.append(row); body.scrollTop = body.scrollHeight;
  return { row, bubble };
}

function resetChat(nextUserId = userId) {
  const changedAccount = nextUserId !== userId;
  revision++;
  pending?.abort(); pending = null;
  voice.cancel();
  userId = nextUserId; history = [];
  conversationId = null; conversationTitle = ''; conversationCreated = false;
  unsavedTurns = []; saving = opening = deleting = false;
  if (changedAccount) { savedChats = []; listRevision++; savedStatus.textContent = nextUserId ? 'Loading saved chats…' : 'Sign in to view saved chats.'; }
  body.replaceChildren(...[...initialMessages.childNodes].map(node => node.cloneNode(true)));
  prompts.hidden = false; input.value = '';
  status.textContent = 'New chat.';
  renderSavedChats(); syncControls();
}

function showLearningLinks(bubble, codes, answer) {
  const curriculum = window.MACHIAVELLI_CURRICULUM;
  const links = document.createElement('div'); links.className = 'chat-learning-links';
  const specific = (codes || []).filter(code => code !== 'path');
  if (!specific.length && codes?.includes('path')) specific.push(...curriculumCodesFromText(answer || '', curriculum));
  for (const code of [...new Set(specific.length ? specific : codes || [])]) {
    const lesson = curriculum.lessons.find(item => item.code === code);
    const module = curriculum.modules.find(item => item.code === code);
    if (code !== 'path' && !lesson && !module) continue;
    const link = document.createElement('a');
    link.href = code === 'path' ? '#learning-path' : `#learning-${code}`;
    link.textContent = lesson ? `Open ${code} · ${lesson.title}` : module ? `Open ${code} · ${module.title}` : 'Open the Primer learning path';
    link.addEventListener('click', event => { event.preventDefault(); window.MachiavelliLearning.openReference(code); });
    links.append(link);
  }
  if (links.children.length) bubble.append(links);
}

function renderSavedChats() {
  savedList.replaceChildren();
  for (const chat of savedChats) {
    const row = document.createElement('div'); row.className = 'chat-history-row' + (chat.id === conversationId ? ' active' : '');
    const open = document.createElement('button'); open.type = 'button'; open.className = 'chat-history-open';
    const title = document.createElement('strong'); title.textContent = chat.title;
    const date = document.createElement('span'); date.textContent = new Date(chat.updated_at).toLocaleDateString(undefined, {month:'short', day:'numeric', year:'numeric'});
    open.append(title, date); if (chat.id === conversationId) open.setAttribute('aria-current', 'true');
    open.addEventListener('click', () => openSavedChat(chat));
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'chat-history-delete'; remove.textContent = 'Delete';
    remove.setAttribute('aria-label', 'Delete chat ' + chat.title);
    remove.addEventListener('click', () => deleteSavedChat(chat));
    row.append(open, remove); savedList.append(row);
  }
  syncControls();
}

async function refreshSavedChats() {
  const owner = userId, current = ++listRevision;
  if (!owner) return;
  savedStatus.textContent = 'Loading saved chats…';
  try {
    const chats = await window.MachiavelliAuth.listChats(owner);
    if (owner !== userId || current !== listRevision) return;
    savedChats = chats;
    savedStatus.textContent = chats.length ? '' : 'No saved conversations yet.';
    renderSavedChats();
  } catch {
    if (owner === userId && current === listRevision) savedStatus.textContent = 'Could not load saved chats. Select Refresh to try again.';
  }
}

function canLeaveChat() {
  return !(pending || saving || opening || deleting) && (!unsavedTurns.length || window.confirm('This chat has unsaved replies. Leave it without saving them?'));
}

async function openSavedChat(chat) {
  if (chat.id === conversationId || !canLeaveChat()) return;
  const owner = userId, current = revision;
  opening = true; syncControls();
  savedStatus.textContent = 'Opening chat…';
  try {
    const turns = await window.MachiavelliAuth.readChat(owner, chat.id);
    if (owner !== userId || current !== revision) return;
    if (!turns.length) { savedStatus.textContent = 'This chat is no longer available.'; return; }
    resetChat();
    conversationId = chat.id; conversationTitle = chat.title; conversationCreated = true;
    for (const turn of turns) {
      message(turn.user_message, 'user');
      const reply = message(turn.assistant_message);
      showSources(reply.bubble, turn.sources || [], turn.citations || []);
      showLearningLinks(reply.bubble, turn.learning_links || [], turn.assistant_message);
      history.push({role:'user',content:turn.user_message}, {role:'assistant',content:turn.assistant_message});
    }
    prompts.hidden = true; status.textContent = 'Saved chat opened.'; savedStatus.textContent = '';
    renderSavedChats();
  } catch {
    if (owner === userId && current === revision) savedStatus.textContent = 'Could not open this chat. Try again.';
  } finally {
    if (owner === userId && current === revision) { opening = false; syncControls(); }
  }
}

async function deleteSavedChat(chat) {
  if (pending || saving || opening || deleting || !window.confirm(`Delete the saved chat “${chat.title}”?`)) return;
  const owner = userId, current = revision;
  deleting = true; syncControls();
  try {
    await window.MachiavelliAuth.deleteChat(owner, chat.id);
    if (owner !== userId || current !== revision) return;
    savedChats = savedChats.filter(item => item.id !== chat.id);
    if (conversationId === chat.id) resetChat();
    renderSavedChats();
    await refreshSavedChats();
  } catch {
    if (owner === userId && current === revision) savedStatus.textContent = 'Could not delete the chat. Try again.';
  } finally {
    if (owner === userId && current === revision) { deleting = false; syncControls(); }
  }
}

async function saveCompletedTurns() {
  if (saving || !unsavedTurns.length) return;
  const owner = userId, current = revision, id = conversationId;
  saving = true; syncControls();
  try {
    while (unsavedTurns.length && owner === userId && current === revision) {
      await window.MachiavelliAuth.appendChat(owner, id, !conversationCreated, conversationTitle, unsavedTurns[0]);
      if (owner !== userId || current !== revision) return;
      conversationCreated = true; unsavedTurns.shift();
      savedChats = [{id, title:conversationTitle, updated_at:new Date().toISOString()}, ...savedChats.filter(chat => chat.id !== id)];
      renderSavedChats();
    }
    if (owner === userId && current === revision) {
      status.textContent = 'Reply ready. Chat saved.';
      await refreshSavedChats();
    }
  } catch {
    if (owner === userId && current === revision) status.textContent = 'Reply ready, but chat history could not be saved. Retry saving.';
  } finally {
    if (owner === userId && current === revision) { saving = false; syncControls(); }
  }
}

function showSources(bubble, sources, citations) {
  if (!sources.length) return;
  const references = document.createElement('div'); references.className = 'chat-sources';
  const title = document.createElement('p'); title.className = 'chat-sources-title';
  title.textContent = citations.length ? 'Source passages' : 'Related reference passages';
  references.append(title);
  for (const source of sources) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const pages = source.pageStart === source.pageEnd ? `PDF p. ${source.pageStart}` : `PDF pp. ${source.pageStart}-${source.pageEnd}`;
    summary.textContent = `[${source.number}] ${source.title}${source.section ? ' · ' + source.section : ''} · ${pages}`;
    const label = document.createElement('p'); label.className = 'chat-source-label';
    label.textContent = [source.sectionTitle, source.version].filter(Boolean).join(' · ');
    const excerpt = document.createElement('blockquote'); excerpt.textContent = source.excerpt;
    details.append(summary, label, excerpt); references.append(details);
  }
  bubble.append(references);
}

async function sendMessage(value) {
  const text = value.trim();
  const submittedDraft = input.value;
  if (!text || pending || saving || opening || deleting || voice.active) return;
  if (text.length > MAX_USER_MESSAGE_CHARS) { status.textContent = 'Please keep your message under 2,000 characters.'; return; }
  // Reserve the UI immediately, including while refreshing an expired login token.
  const controller = new AbortController(); pending = controller; syncControls();
  const requestRevision = revision;
  try {
    const session = await window.MachiavelliAuth?.getSession();
    if (controller.signal.aborted || requestRevision !== revision) return;
    if (!session) {
      window.MachiavelliAuth?.requireSignIn();
      status.textContent = 'Please sign in to chat with Velli.';
      return;
    }
    if (session.userId !== userId) {
      resetChat(session.userId);
      status.textContent = 'Your signed-in account changed. Start a new message.';
      void refreshSavedChats();
      return;
    }
    const own = message(text, 'user');
    const answer = message('Velli is thinking...');
    prompts.hidden = true;
    if (submittedDraft.trim() === text && input.value === submittedDraft) input.value = '';
    status.textContent = 'Velli is thinking...';
    const context = chatContext(history, text);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(50000)]),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ messages: [...context, { role: 'user', content: text }], useWorkplaceContext: true })
      });
      const result = await readChatReply(response, reply => {
        if (revision !== requestRevision) return;
        answer.bubble.textContent = reply;
        body.scrollTop = body.scrollHeight;
      });
      if (revision !== requestRevision) return;
      history.push({ role: 'user', content: text }, { role: 'assistant', content: result.reply });
      showSources(answer.bubble, result.sources, result.citations);
      showLearningLinks(answer.bubble, result.learningLinks, result.reply);
      if (!conversationId) {
        conversationId = crypto.randomUUID();
        conversationTitle = Array.from(text.replace(/\s+/g, ' ')).slice(0, 100).join('');
      }
      unsavedTurns.push({id:crypto.randomUUID(), user_message:text, assistant_message:result.reply,
        sources:result.sources.map(({pageBlocks, ...source}) => source), citations:result.citations, learning_links:result.learningLinks});
      await saveCompletedTurns();
    } catch (error) {
      if (revision !== requestRevision || controller.signal.aborted) return;
      answer.bubble.textContent = error.name === 'TimeoutError' ? 'The reply took too long. Please try again.'
        : error instanceof TypeError ? 'Could not connect to Velli. Check your connection and try again.' : error.message;
      answer.bubble.classList.add('chat-error');
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'prompt-chip chat-retry'; retry.textContent = 'Retry message';
      retry.addEventListener('click', () => { if (pending || voice.active) return; own.row.remove(); answer.row.remove(); sendMessage(text); });
      answer.bubble.append(document.createElement('br'), retry);
      status.textContent = 'Message was not completed. You can retry or edit it.';
      if (!input.value) input.value = text;
      if (error.status === 401) window.MachiavelliAuth?.requireSignIn();
    }
  } catch {
    if (revision === requestRevision) status.textContent = 'Could not check your sign-in. Please try again.';
  } finally {
    if (pending === controller) { pending = null; syncControls(); }
  }
}

send.addEventListener('click', () => sendMessage(input.value));
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(input.value); }
});
document.querySelectorAll('[data-prompt]').forEach(button => button.addEventListener('click', () => sendMessage(button.dataset.prompt)));
newChat.addEventListener('click', () => { if (canLeaveChat()) { resetChat(); input.focus(); } });
document.getElementById('refresh-chats').addEventListener('click', refreshSavedChats);
retrySave.addEventListener('click', saveCompletedTurns);
window.addEventListener('machiavelli:chathistory', refreshSavedChats);
window.addEventListener('machiavelli:auth', event => {
  if (event.detail.userId !== userId) resetChat(event.detail.userId);
  if (userId) void refreshSavedChats();
});
window.addEventListener('machiavelli:chatvisibility', event => {
  if (!event.detail.visible) voice.cancel('Voice input canceled.');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) voice.cancel('Voice input canceled.');
});
window.addEventListener('pagehide', () => voice.cancel());
// Auth may have initialized before this module finished loading.
const startupRevision = revision;
window.MachiavelliAuth?.getSession().then(session => {
  if (!pending && revision === startupRevision && (session?.userId || null) !== userId) {
    resetChat(session?.userId || null);
    if (userId) void refreshSavedChats();
  }
}).catch(() => {});
