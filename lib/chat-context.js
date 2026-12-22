export const MAX_USER_MESSAGE_CHARS = 2000;
export const MAX_ASSISTANT_MESSAGE_CHARS = 8000;
export const MAX_CONTEXT_CHARS = 16000;
export const MAX_COMPLETED_TURNS = 12;

export function chatContext(history, nextMessage) {
  const context = history.slice(-2 * MAX_COMPLETED_TURNS);
  let length = context.reduce((total, item) => total + item.content.length, nextMessage.length);
  while (context.length && length > MAX_CONTEXT_CHARS) {
    const [user, assistant] = context.splice(0, 2);
    length -= user.content.length + assistant.content.length;
  }
  return context;
}
