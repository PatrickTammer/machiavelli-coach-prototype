export async function readChatReply(response, onDelta) {
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw Object.assign(new Error(problem.error || 'Velli could not reply. Please try again.'), { status: response.status });
  }
  if (!response.body) throw new Error('The reply could not load. Please try again.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', reply = '', completed = false, truncated = false, sources = [], citations = [], learningLinks = [];
  function consume(line) {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'error') throw new Error(event.error);
    if (event.type === 'sources' && Array.isArray(event.sources)) sources = event.sources.slice(0, 3);
    if (event.type === 'delta' && typeof event.text === 'string') {
      reply += event.text;
      onDelta(reply);
    }
    if (event.type === 'done') {
      completed = true; truncated = event.truncated === true;
      if (typeof event.text === 'string' && event.text !== reply) { reply = event.text; onDelta(reply); }
      if (Array.isArray(event.learningLinks)) learningLinks = event.learningLinks.filter(code => typeof code === 'string').slice(0, 12);
      if (Array.isArray(event.citations)) citations = event.citations.filter(value => Number.isInteger(value) && sources.some(source => source.number === value));
    }
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        consume(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      }
      if (buffer.length > 65536 || reply.length > 20000) throw new Error('The reply exceeded its limit. Please start a new chat.');
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
    if (!completed || !reply.trim()) throw new Error('The reply was interrupted. Please resend your message.');
    return { reply, truncated, sources, citations, learningLinks };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
