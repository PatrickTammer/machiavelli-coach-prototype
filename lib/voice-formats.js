export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
export const MAX_RECORDING_MS = 60_000;

// Chrome/Firefox commonly record WebM or Ogg, while Safari may record MP4.
const extensions = {
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/x-m4a': 'm4a'
};

export function audioFormat(contentType = '') {
  const mimeType = contentType.split(';')[0].trim().toLowerCase();
  return Object.hasOwn(extensions, mimeType) ? { mimeType, extension: extensions[mimeType] } : null;
}
