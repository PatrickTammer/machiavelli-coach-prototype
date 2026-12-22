// WebM's declared duration is optional and can disagree with the actual media.
// Walk the EBML structure without trusting seek indexes or duration headers.
const SEGMENT = 0x18538067, CLUSTER = 0x1f43b675, INFO = 0x1549a966;
const SEGMENT_ELEMENTS = new Set([CLUSTER, INFO, 0x1654ae6b, 0x114d9b74, 0x1c53bb6b, 0x1941a469, 0x1043a770, 0x1254c367]);
function vint(bytes, offset, end, keepMarker = false) {
  let width = 1, marker = 0x80;
  while (marker && !(bytes[offset] & marker)) { width++; marker >>= 1; }
  if (!marker || offset + width > end || (keepMarker && width > 4)) throw new Error('Invalid EBML integer');
  let value = BigInt(keepMarker ? bytes[offset] : bytes[offset] & (marker - 1));
  for (let i = 1; i < width; i++) value = value * 256n + BigInt(bytes[offset + i]);
  const unknown = !keepMarker && value === (1n << BigInt(width * 7)) - 1n;
  if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid EBML size');
  return { value: Number(value), width, unknown };
}
function element(bytes, offset, end) {
  const id = vint(bytes, offset, end, true);
  const size = vint(bytes, offset + id.width, end);
  const start = offset + id.width + size.width;
  const stop = size.unknown ? end : start + size.value;
  if (stop > end || (size.unknown && id.value !== SEGMENT && id.value !== CLUSTER)) throw new Error('Invalid EBML element');
  return { id: id.value, start, stop, unknown: size.unknown };
}
function uint(bytes, start, stop) {
  if (stop <= start || stop - start > 6) throw new Error('Invalid unsigned integer');
  return bytes.readUIntBE(start, stop - start);
}

// Opus packets carry their frame count and frame duration in the TOC byte(s).
function opusSeconds(bytes, start, stop) {
  if (start >= stop) throw new Error('Empty Opus packet');
  const toc = bytes[start], config = toc >> 3, control = toc & 3;
  const frameMs = config >= 16 ? 2.5 * 2 ** (config & 3) : config >= 12 ? 10 * 2 ** (config & 1) : [10, 20, 40, 60][config & 3];
  const frames = control === 0 ? 1 : control < 3 ? 2 : (bytes[start + 1] & 63);
  if ((control === 3 && start + 1 >= stop) || !frames || frames * frameMs > 120) throw new Error('Invalid Opus frame count');
  return frames * frameMs / 1000;
}
function blockInfo(bytes, start, stop, tracks) {
  const track = vint(bytes, start, stop);
  let pos = start + track.width;
  if (track.unknown || !tracks.has(track.value) || pos + 3 >= stop) throw new Error('Invalid WebM block');
  const timestamp = bytes.readInt16BE(pos), lacing = (bytes[pos + 2] >> 1) & 3;
  pos += 3;
  const sizes = [];
  if (lacing) {
    const count = bytes[pos++] + 1;
    if (count < 2) throw new Error('Invalid WebM lacing');
    if (lacing === 2) {
      if ((stop - pos) % count) throw new Error('Invalid fixed lace');
      sizes.push(...Array(count - 1).fill((stop - pos) / count));
    } else if (lacing === 1) {
      for (let frame = 1; frame < count; frame++) {
        let size = 0, byte;
        do {
          if (pos >= stop) throw new Error('Invalid Xiph lace');
          byte = bytes[pos++]; size += byte;
        } while (byte === 255);
        sizes.push(size);
      }
    } else {
      for (let frame = 1; frame < count; frame++) {
        const size = vint(bytes, pos, stop); pos += size.width;
        if (size.unknown) throw new Error('Invalid EBML lace');
        sizes.push(frame === 1 ? size.value : sizes.at(-1) + size.value - (2 ** (7 * size.width - 1) - 1));
      }
    }
  }
  sizes.push(stop - pos - sizes.reduce((sum, size) => sum + size, 0));
  let seconds = 0;
  for (const size of sizes) {
    if (!Number.isSafeInteger(size) || size <= 0 || pos + size > stop) throw new Error('Invalid packet bounds');
    seconds += opusSeconds(bytes, pos, pos + size);
    pos += size;
  }
  return { timestamp, seconds };
}

export function webmDuration(bytes, trackInfo) {
  const tracks = new Set(trackInfo.map(track => track.id));
  // Browser WebM recordings use Opus, whose packet duration can be validated
  // even if overlapping timecodes or understated metadata conceal long media.
  if (trackInfo.length !== 1 || trackInfo[0].codecId !== 'A_OPUS' || trackInfo[0].type !== 2) return null;
  try {
    const header = element(bytes, 0, bytes.length);
    if (header.id !== 0x1a45dfa3) return null;
    const segment = element(bytes, header.stop, bytes.length);
    if (segment.id !== SEGMENT || segment.stop !== bytes.length) return null;
    let scale = 1000000, maxEnd = 0, maxEndTicks = 0, infoSeen = false, packets = 0;
    // Record timestamp and encoded duration separately so Info can appear after clusters.
    const blocks = [];
    for (let offset = segment.start; offset < segment.stop;) {
      const item = element(bytes, offset, segment.stop);
      offset = item.stop;
      if (item.id === INFO) {
        if (infoSeen) return null;
        infoSeen = true;
        for (let pos = item.start; pos < item.stop;) {
          const child = element(bytes, pos, item.stop); pos = child.stop;
          if (child.id === 0x2ad7b1) scale = uint(bytes, child.start, child.stop);
        }
      } else if (item.id === CLUSTER) {
        let timestamp = null;
        const clusterBlocks = [];
        for (let pos = item.start; pos < item.stop;) {
          const child = element(bytes, pos, item.stop);
          if (item.unknown && SEGMENT_ELEMENTS.has(child.id)) { offset = pos; break; }
          pos = child.stop;
          if (child.unknown) return null;
          if (child.id === 0xe7) {
            if (timestamp !== null) return null;
            timestamp = uint(bytes, child.start, child.stop);
          } else if (child.id === 0xa3) clusterBlocks.push(blockInfo(bytes, child.start, child.stop, tracks));
          else if (child.id === 0xa0) {
            let block = null, duration = 0;
            for (let group = child.start; group < child.stop;) {
              const part = element(bytes, group, child.stop); group = part.stop;
              if (part.id === 0xa1) {
                if (block) return null;
                block = blockInfo(bytes, part.start, part.stop, tracks);
              } else if (part.id === 0x9b) duration = uint(bytes, part.start, part.stop);
            }
            if (!block) return null;
            clusterBlocks.push({ ...block, duration });
          }
        }
        if (timestamp === null) return null;
        for (const block of clusterBlocks) blocks.push({ ...block, timestamp: timestamp + block.timestamp });
      } else if (item.unknown) return null;
    }
    if (!scale || !blocks.length) return null;
    for (const block of blocks) {
      packets += block.seconds;
      const end = block.timestamp * scale / 1e9 + block.seconds;
      maxEnd = Math.max(maxEnd, end);
      maxEndTicks = Math.max(maxEndTicks, block.timestamp + (block.duration || 0));
    }
    return Math.max(maxEnd, maxEndTicks * scale / 1e9, packets);
  } catch { return null; }
}
