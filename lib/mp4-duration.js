// AAC-LC samples contain a fixed number of PCM frames. MP4 timing fields may
// disagree with the encoded sample count, so verify both and the media ranges.
const invalid = () => { throw new Error('Invalid MP4 audio'); };
const rates = [96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];

export function mp4Duration(bytes) {
  try {
    function u32(pos, end) { if (pos + 4 > end) invalid(); return bytes.readUInt32BE(pos); }
    function u64(pos, end) {
      if (pos + 8 > end) invalid();
      const value = bytes.readBigUInt64BE(pos);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
      return Number(value);
    }
    function boxes(start, end) {
      const result = [];
      while (start < end) {
        if (start + 8 > end) invalid();
        const type = bytes.toString('ascii', start + 4, start + 8);
        let size = u32(start, end), header = 8;
        if (size === 1) { size = u64(start + 8, end); header = 16; }
        if (size === 0) size = end - start;
        if (size < header || size > end - start) invalid();
        result.push({type, start, data: start + header, end: start + size});
        start += size;
      }
      return result;
    }
    const children = box => boxes(box.data, box.end);
    const one = (items, type, required = true) => {
      const matches = items.filter(item => item.type === type);
      if (matches.length > 1 || (required && !matches.length)) invalid();
      return matches[0];
    };
    const flag = box => u32(box.data, box.end) & 0xffffff;
    function table(box, width) {
      const count = u32(box.data + 4, box.end), start = box.data + 8;
      if (start + count * width !== box.end) invalid();
      return Array.from({length: count}, (_, index) => start + index * width);
    }

    // Read the MPEG-4 descriptors structurally, including their variable sizes.
    function descriptor(start, end, expected) {
      if (start >= end || bytes[start++] !== expected) invalid();
      let size = 0, complete = false;
      for (let j = 0; j < 4; j++) {
        if (start >= end) invalid();
        const value = bytes[start++]; size = size * 128 + (value & 127);
        if (!(value & 128)) { complete = true; break; }
      }
      if (!complete || start + size > end) invalid();
      return {start, end: start + size};
    }
    function aacConfig(sampleEntry) {
      if (sampleEntry.type !== 'mp4a' || sampleEntry.data + 28 > sampleEntry.end) invalid();
      const version = bytes.readUInt16BE(sampleEntry.data + 8);
      if (version !== 0 && version !== 1) invalid();
      const entryChildren = boxes(sampleEntry.data + 28 + (version === 1 ? 16 : 0), sampleEntry.end);
      const wave = one(entryChildren, 'wave', false);
      const esds = one(wave ? children(wave) : entryChildren, 'esds');
      const es = descriptor(esds.data + 4, esds.end, 3);
      let pos = es.start + 3;
      if (pos > es.end) invalid();
      const options = bytes[es.start + 2];
      if (options & 128) pos += 2;
      if (options & 64) { if (pos >= es.end) invalid(); pos += 1 + bytes[pos]; }
      if (options & 32) pos += 2;
      const config = descriptor(pos, es.end, 4);
      if (config.start + 13 > config.end || bytes[config.start] !== 0x40) invalid();
      const audio = descriptor(config.start + 13, config.end, 5);
      let bit = audio.start * 8;
      function bits(count) {
        if (bit + count > audio.end * 8) invalid();
        let result = 0;
        for (let i = 0; i < count; i++, bit++) result = result * 2 + ((bytes[bit >> 3] >> (7 - bit % 8)) & 1);
        return result;
      }
      const object = bits(5), index = bits(4);
      const rate = index === 15 ? bits(24) : rates[index];
      const channels = bits(4);
      if (object !== 2 || !rate || !channels || channels > 7) invalid();
      const frames = bits(1) ? 960 : 1024;
      return {rate, frames};
    }

    const top = boxes(0, bytes.length), movie = one(top, 'moov');
    const mdats = top.filter(box => box.type === 'mdat');
    if (!mdats.length) return null;
    const moov = children(movie), track = children(one(moov, 'trak'));
    const tkhd = one(track, 'tkhd'), trackId = u32(tkhd.data + (bytes[tkhd.data] === 1 ? 20 : 12), tkhd.end);
    const media = children(one(track, 'mdia')), mdhd = one(media, 'mdhd');
    const timeScale = u32(mdhd.data + (bytes[mdhd.data] === 1 ? 20 : 12), mdhd.end);
    if (!timeScale || !trackId) return null;
    const handler = one(media, 'hdlr');
    if (bytes.toString('ascii', handler.data + 8, handler.data + 12) !== 'soun') return null;
    const stbl = children(one(children(one(media, 'minf')), 'stbl'));
    const stsd = one(stbl, 'stsd'), entries = boxes(stsd.data + 8, stsd.end);
    if (u32(stsd.data + 4, stsd.end) !== 1 || entries.length !== 1) return null;
    const {rate, frames} = aacConfig(entries[0]);
    const ranges = [];
    let count = 0, timedTicks = 0, endTicks = 0;
    function addRange(start, size) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size <= 0) invalid();
      let low = 0, high = mdats.length - 1;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2), box = mdats[mid];
        if (start < box.data) high = mid - 1;
        else if (start >= box.end) low = mid + 1;
        else {
          if (start + size > box.end) invalid();
          ranges.push([start, start + size]);
          return;
        }
      }
      invalid();
    }
    // Conventional MP4: reconcile sizes, chunk offsets and samples per chunk.
    const stsz = one(stbl, 'stsz', false), stz2 = one(stbl, 'stz2', false);
    if (Boolean(stsz) === Boolean(stz2)) return null;
    const sizesBox = stsz || stz2;
    const sampleCount = u32(sizesBox.data + 8, sizesBox.end);
    if (sampleCount > bytes.length) return null;
    let sizes;
    if (stsz) {
      const fixed = u32(stsz.data + 4, stsz.end);
      if (stsz.data + 12 + (fixed ? 0 : sampleCount * 4) !== stsz.end) return null;
      sizes = index => fixed || u32(stsz.data + 12 + index * 4, stsz.end);
    } else {
      const width = bytes[stz2.data + 7], start = stz2.data + 12;
      if (![4,8,16].includes(width) || start + Math.ceil(sampleCount * width / 8) !== stz2.end) return null;
      sizes = index => width === 4 ? (bytes[start + (index >> 1)] >> (index % 2 ? 0 : 4)) & 15 : width === 8 ? bytes[start + index] : bytes.readUInt16BE(start + index * 2);
    }
    const counts = one(stbl, 'stts');
    let timedSamples = 0;
    for (const pos of table(counts, 8)) {
      const n = u32(pos, counts.end), duration = u32(pos + 4, counts.end);
      if (!n || !duration) invalid();
      timedSamples += n; timedTicks += n * duration;
    }
    if (timedSamples !== sampleCount || !Number.isSafeInteger(timedTicks)) return null;
    const stco = one(stbl, 'stco', false), co64 = one(stbl, 'co64', false);
    if (Boolean(stco) === Boolean(co64)) return null;
    const chunks = table(stco || co64, stco ? 4 : 8);
    const stsc = one(stbl, 'stsc'), mapping = table(stsc, 12).map(pos => ({first:u32(pos,stsc.end), count:u32(pos+4,stsc.end), description:u32(pos+8,stsc.end)}));
    if (mapping.some((entry, index) => !entry.count || entry.description !== 1 || entry.first > chunks.length || (index === 0 ? entry.first !== 1 : entry.first <= mapping[index-1].first))) return null;
    let index = 0, entry = 0;
    for (let chunk = 0; chunk < chunks.length; chunk++) {
      if (!mapping.length) return null;
      if (mapping[entry + 1]?.first === chunk + 1) entry++;
      const start = stco ? u32(chunks[chunk], stco.end) : u64(chunks[chunk], co64.end);
      let size = 0;
      for (let n = 0; n < mapping[entry].count; n++) {
        if (index >= sampleCount) invalid();
        const value = sizes(index++);
        if (!value) invalid();
        size += value;
      }
      addRange(start, size);
    }
    if (index !== sampleCount) return null;
    count = sampleCount; endTicks = timedTicks;

    // Fragmented MediaRecorder files: every sample must map into an mdat.
    const mvex = one(moov, 'mvex', false);
    const trex = mvex && one(children(mvex), 'trex');
    if (trex && u32(trex.data + 4, trex.end) !== trackId) return null;
    for (const moof of top.filter(box => box.type === 'moof')) {
      const traf = children(one(children(moof), 'traf'));
      const tfhd = one(traf, 'tfhd'), flags = flag(tfhd);
      if (u32(tfhd.data + 4, tfhd.end) !== trackId) return null;
      let pos = tfhd.data + 8;
      const base = flags & 1 ? u64(pos, tfhd.end) : moof.start;
      if (flags & 1) pos += 8;
      const description = flags & 2 ? u32(pos, tfhd.end) : trex ? u32(trex.data + 8, trex.end) : 1;
      if (flags & 2) pos += 4;
      if (description !== 1) return null;
      const defaultDuration = flags & 8 ? u32(pos, tfhd.end) : trex ? u32(trex.data + 12, trex.end) : 0;
      if (flags & 8) pos += 4;
      const defaultSize = flags & 16 ? u32(pos, tfhd.end) : trex ? u32(trex.data + 16, trex.end) : 0;
      if (flags & 16) pos += 4;
      if (flags & 32) pos += 4;
      if (pos !== tfhd.end) return null;
      const tfdt = one(traf, 'tfdt', false);
      let decode = tfdt ? (bytes[tfdt.data] === 1 ? u64(tfdt.data + 4, tfdt.end) : u32(tfdt.data + 4, tfdt.end)) : endTicks;
      let offset = base;
      for (const run of traf.filter(box => box.type === 'trun')) {
        const runFlags = flag(run), n = u32(run.data + 4, run.end);
        if (!n || n > bytes.length - count) return null;
        let p = run.data + 8;
        if (runFlags & 1) { if (p + 4 > run.end) invalid(); offset = base + bytes.readInt32BE(p); p += 4; }
        if (runFlags & 4) p += 4;
        let size = 0, ticks = 0;
        for (let i = 0; i < n; i++) {
          const duration = runFlags & 256 ? u32(p, run.end) : defaultDuration;
          if (runFlags & 256) p += 4;
          const length = runFlags & 512 ? u32(p, run.end) : defaultSize;
          if (runFlags & 512) p += 4;
          if (runFlags & 1024) p += 4;
          if (runFlags & 2048) p += 4;
          if (!duration || !length) invalid();
          size += length; ticks += duration;
        }
        if (p !== run.end) return null;
        addRange(offset, size); offset += size;
        count += n; timedTicks += ticks; decode += ticks; endTicks = Math.max(endTicks, decode);
      }
    }
    ranges.sort((a,b) => a[0] - b[0]);
    if (!count || ranges.some((range, i) => i && range[0] < ranges[i-1][1]) || !Number.isSafeInteger(timedTicks) || !Number.isSafeInteger(endTicks)) return null;
    const encoded = count * frames / rate;
    return {encoded, timeline: Math.max(timedTicks, endTicks) / timeScale, consistent: Math.abs(encoded - timedTicks / timeScale) <= 0.5};
  } catch { return null; }
}
