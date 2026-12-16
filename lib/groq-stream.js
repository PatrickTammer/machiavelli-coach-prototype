// Read only the model's answer, never its reasoning or provider metadata.
export async function* groqEvents(body) {
  if (!body) throw new Error('Missing response stream');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', data = [], finished = false, reason = null, outputLength = 0;
  function event() {
    const payload = data.join('\n');
    data = [];
    if (!payload) return [];
    if (payload === '[DONE]') {
      finished = true;
      return [{ type: 'done', truncated: reason === 'length' }];
    }
    const value = JSON.parse(payload);
    if (value.error) throw new Error('Provider stream error');
    const choice = value.choices?.[0];
    if (choice?.finish_reason) reason = choice.finish_reason;
    const text = choice?.delta?.content;
    if (typeof text !== 'string' || !text) return [];
    outputLength += text.length;
    if (outputLength > 16000) throw new Error('Response exceeded limit');
    return [{ type: 'delta', text: text.replace(/\u2014/g, ', ') }];
  }
  try {
    while (!finished) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line === '') {
          for (const item of event()) yield item;
          if (finished) break;
        } else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (buffer.length > 65536) throw new Error('Invalid provider stream');
      if (chunk.done) break;
    }
    if (!finished) throw new Error('Interrupted provider stream');
    if (!outputLength) throw new Error('Empty model response');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
