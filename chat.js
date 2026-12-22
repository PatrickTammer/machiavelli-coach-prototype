import { readChatReply } from './chat-stream.js';
import { createVoiceInput } from './voice-input.js';
import { chatContext, MAX_USER_MESSAGE_CHARS } from './lib/chat-context.js';

const body = document.getElementById('chat-body');
const input = document.getElementById('chat-message');
const send = document.getElementById('send-message');
const prompts = document.getElementById('quick-prompts');
const status = document.getElementById('chat-status');
const initialMessages = body.cloneNode(true);
let history = [], userId = null, pending = null, revision = 0;
const voice = createVoiceInput({
  button: document.getElementById('voice-message'), input, status,
  getSession: () => window.MachiavelliAuth?.getSession(), getUserId: () => userId,
  requireSignIn: () => window.MachiavelliAuth?.requireSignIn(), onBusyChange: syncControls
});

function syncControls() {
  send.disabled = Boolean(pending) || voice.active;
  prompts.querySelectorAll('button').forEach(button => { button.disabled = voice.active; });
  voice.setChatBusy(Boolean(pending));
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
  revision++;
  pending?.abort(); pending = null;
  voice.cancel();
  userId = nextUserId; history = [];
  body.replaceChildren(...[...initialMessages.childNodes].map(node => node.cloneNode(true)));
  prompts.hidden = false; input.value = ''; syncControls();
  status.textContent = 'New chat. Previous messages have been cleared from this page.';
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
  if (!text || pending || voice.active) return;
  if (text.length > MAX_USER_MESSAGE_CHARS) { status.textContent = 'Please keep your message under 2,000 characters.'; return; }
  // Reserve the UI immediately, including while refreshing an expired login token.
  let controller = new AbortController(); pending = controller; syncControls();
  let requestRevision = revision;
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
      controller = new AbortController();
      pending = controller;
      syncControls();
      requestRevision = revision;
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
      history = [...context, { role: 'user', content: text }, { role: 'assistant', content: result.reply }];
      showSources(answer.bubble, result.sources, result.citations);
      status.textContent = result.truncated ? 'Reply reached its length limit. Ask Velli to continue.' : 'Reply ready.';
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
document.getElementById('new-chat').addEventListener('click', () => { resetChat(); input.focus(); });
window.addEventListener('machiavelli:auth', event => {
  if (event.detail.userId !== userId) resetChat(event.detail.userId);
});
window.addEventListener('machiavelli:chatvisibility', event => {
  if (!event.detail.visible) voice.cancel('Voice input canceled.');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) voice.cancel('Voice input canceled.');
});
window.addEventListener('pagehide', () => voice.cancel());
// Auth may have initialized before this module finished loading.
window.MachiavelliAuth?.getSession().then(session => {
  if (!pending && session?.userId !== userId) resetChat(session?.userId || null);
}).catch(() => {});
