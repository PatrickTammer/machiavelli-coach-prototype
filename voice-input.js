import { audioFormat, MAX_RECORDING_MS, MAX_VOICE_BYTES } from './lib/voice-formats.js';

export function createVoiceInput({ button, input, status, getSession, getUserId, requireSignIn, onBusyChange }) {
  let capture = null;
  let chatBusy = false;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  button.hidden = !supported;

  function render() {
    const recording = capture?.phase === 'recording';
    const label = recording ? 'Stop recording' : capture ? 'Cancel voice input' : 'Dictate message';
    button.dataset.state = capture?.phase || 'idle';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = !supported || chatBusy;
  }

  function release(current) {
    clearTimeout(current.timer);
    current.controller.abort();
    if (current.recorder && current.recorder.state !== 'inactive') {
      try { current.recorder.stop(); } catch { /* It may have just stopped. */ }
    }
    current.stream?.getTracks().forEach(track => track.stop());
    current.chunks.length = 0;
  }

  function finish(current, message) {
    if (capture !== current) return;
    capture = null;
    release(current);
    render();
    onBusyChange();
    if (message) status.textContent = message;
  }

  function cancel(message = '') {
    if (capture) finish(capture, message);
  }

  async function transcribe(current) {
    if (capture !== current) return;
    clearTimeout(current.timer);
    current.stream.getTracks().forEach(track => track.stop());
    const format = audioFormat(current.recorder.mimeType || current.chunks[0]?.type || '');
    const audio = format && new Blob(current.chunks, { type: format.mimeType });
    current.chunks.length = 0;
    if (!audio?.size) { finish(current, 'No usable audio was recorded. Please try again.'); return; }
    current.phase = 'transcribing';
    render();
    status.textContent = 'Transcribing your recording…';
    try {
      const session = await getSession();
      if (capture !== current) return;
      if (!session || session.userId !== current.userId) {
        finish(current, 'Please sign in again before recording.');
        if (!session) requireSignIn();
        return;
      }
      const response = await fetch('/api/transcribe', {
        method: 'POST', signal: AbortSignal.any([current.controller.signal, AbortSignal.timeout(45_000)]),
        headers: { 'Content-Type': audio.type, Authorization: `Bearer ${session.accessToken}` }, body: audio
      });
      if (capture !== current) return;
      const result = await response.json().catch(() => ({}));
      if (capture !== current) return;
      if (!response.ok) {
        finish(current, result.error || 'Could not transcribe the recording. Please try again.');
        if (response.status === 401) requireSignIn();
        return;
      }
      const transcript = typeof result.text === 'string' ? result.text.trim() : '';
      if (!transcript) { finish(current, 'No speech was transcribed. Try recording again.'); return; }
      input.value = [input.value.trimEnd(), transcript].filter(Boolean).join(' ');
      finish(current, input.value.length > input.maxLength
        ? 'Transcript added. Shorten your message to 2,000 characters before sending.'
        : 'Transcript added. Review or edit your message, then send it.');
      input.focus({ preventScroll: true });
    } catch {
      finish(current, 'Voice input could not connect. Please try again.');
    }
  }

  function stop(current) {
    if (capture !== current || current.phase !== 'recording') return;
    clearTimeout(current.timer);
    current.phase = 'stopping';
    render();
    status.textContent = 'Finishing your recording…';
    try { current.recorder.stop(); }
    catch { finish(current, 'Could not finish recording. Please try again.'); }
  }

  async function start() {
    if (chatBusy || capture || !supported) return;
    const userId = getUserId();
    if (!userId) { requireSignIn(); return; }
    const current = { userId, phase: 'permission', controller: new AbortController(), chunks: [], size: 0 };
    capture = current;
    render();
    onBusyChange();
    status.textContent = 'Allow microphone access to start dictation.';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (capture !== current) { stream.getTracks().forEach(track => track.stop()); return; }
      current.stream = stream;
      const preferred = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
      const mimeType = preferred.find(type => MediaRecorder.isTypeSupported?.(type));
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64_000 });
      current.recorder = recorder;
      recorder.ondataavailable = event => {
        if (capture !== current || !event.data.size) return;
        current.size += event.data.size;
        if (current.size > MAX_VOICE_BYTES) { finish(current, 'Recording is too large. Try a shorter recording.'); return; }
        current.chunks.push(event.data);
      };
      recorder.onstop = () => transcribe(current);
      recorder.onerror = () => finish(current, 'Microphone recording failed. Please try again.');
      recorder.start(1000);
      current.phase = 'recording';
      render();
      status.textContent = 'Recording. Tap stop when you’re done (up to 60 seconds).';
      current.timer = setTimeout(() => stop(current), MAX_RECORDING_MS);
    } catch (error) {
      finish(current, error.name === 'NotAllowedError' ? 'Microphone access was denied. Allow it in your browser settings to dictate.'
        : error.name === 'NotFoundError' ? 'No microphone was found. You can still type your message.'
          : 'Could not start recording. Check your microphone and try again.');
    }
  }

  button.addEventListener('click', () => {
    if (capture?.phase === 'recording') stop(capture);
    else if (capture) cancel('Voice input canceled.');
    else start();
  });
  render();
  return {
    get active() { return Boolean(capture); },
    cancel,
    setChatBusy(busy) { chatBusy = busy; render(); }
  };
}
