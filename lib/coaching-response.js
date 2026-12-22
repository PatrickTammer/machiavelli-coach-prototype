// The server owns quotation text, page numbers and citation metadata.
const text = { type: 'string' };
const MODES = ['discovery', 'exploration', 'advice', 'direct'];
export const COACHING_RESPONSE_FORMAT = { type: 'json_schema', json_schema: {
  name: 'grounded_coaching', strict: true, schema: {
    type: 'object', additionalProperties: false,
    properties: { mode: { type: 'string', enum: MODES }, reflection: text, answer: text, question: text,
      evidence: { type: 'array', items: { type: 'string' } } },
    required: ['mode', 'reflection', 'answer', 'question', 'evidence']
  }
} };
const normalize = value => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const SOURCE_CLAIM = /\b(?:the primer|the operator['’]s primer|the (?:source|resource|reference|document|passage) (?:says|recommends|suggests|states|supports)|according to|PDF\s+p(?:age)?|F\d{1,2}[ab]?\.\d{1,2})\b|\[\d+\]/i;
const PAGE_CLAIM = /\b(?:PDF\s*)?(?:pages?(?:\s+number)?|pp?\.?)\s*[:#]?\s*\d+\b/i;
const SECTION_CLAIM = /\bF\d{1,2}[ab]?\.\d{1,2}\b/gi;
const ATTRIBUTION = /\b(?:(?:the )?(?:operator['’]s )?primer|according to (?:the )?(?:primer|operator['’]s primer|source|document|reference)|the (?:source|resource|reference|document|passage) (?:\w+ ){0,2}(?:says|recommends|suggests|states|supports|argues|teaches|proves|explains|claims|shows|concludes))\b/i;
function suggestion(value, max) {
  if (typeof value !== 'string' || value.length > max) return '';
  const cleaned = value.trim().replace(/\u2014/g, ', ').replace(/\*\*/g, '');
  if (SOURCE_CLAIM.test(cleaned) || PAGE_CLAIM.test(cleaned) || ATTRIBUTION.test(cleaned)) return '';
  return cleaned;
}

export function evidenceOptions(sources) {
  const options = [], seen = new Set();
  for (const source of sources) {
    let count = 0;
    for (const block of source.pageBlocks || []) {
      // A page's first heading and labels are not evidence sentences. All offered
      // text must still be a literal substring of the original physical page.
      let body = block.text;
      if (/^F\d{1,2}[ab]?\.\d{1,2}\s*[-:]/i.test(body.trim())) body = body.includes('PRINCIPLE:') ? body.split('PRINCIPLE:').slice(1).join('PRINCIPLE:') : '';
      const segments = body.split(/\b(?:PRINCIPLE|MECHANISM|CASE|OPERATING RULE|EVIDENCE NOTE):\s*/);
      for (const segment of segments) for (const sentence of normalize(segment).split(/(?<=[.!?])\s+(?=[A-Z“"])/)) {
        const quote = sentence.trim();
        if (count >= 8 || quote.length < 25 || quote.length > 280 || !/[.!?][”"]?$/.test(quote)
          || /\u2014/.test(quote) || seen.has(quote) || !normalize(block.text).includes(quote)) continue;
        seen.add(quote); count++;
        options.push({ id: `q${options.length + 1}`, source: source.number, page: block.page, quote });
      }
    }
  }
  return options;
}

export function coachingResponseFormat(sources) {
  const format = structuredClone(COACHING_RESPONSE_FORMAT);
  const ids = evidenceOptions(sources).map(option => option.id);
  // Strict decoding cannot invent a quote ID. With no options the prompt asks
  // for []; the sentinel is never rendered as a source if a model selects it.
  format.json_schema.schema.properties.evidence.items.enum = ids.length ? ids : ['no_evidence'];
  return format;
}

export function renderCoachingResponse(raw, sources, messages = [], { overview = null, knowledgeUnavailable = false } = {}) {
  if (typeof raw !== 'string' || raw.length > 16000) throw new Error('Invalid coaching response');
  const value = JSON.parse(raw);
  if (!value || Array.isArray(value) || !MODES.includes(value.mode)
    || !['reflection', 'answer', 'question'].every(key => typeof value[key] === 'string')
    || !Array.isArray(value.evidence)) throw new Error('Invalid coaching response');
  const dialogue = value.mode === 'discovery' || value.mode === 'exploration';
  const reflection = dialogue ? suggestion(value.reflection, value.mode === 'discovery' ? 500 : 900) : '';
  const question = suggestion(value.question, 350);
  // Discovery can use retrieved concepts privately, but a question should stand on its own.
  // Never show an answer or script generated prematurely in a dialogue turn.
  if (dialogue && !question) throw new Error('Missing coaching question');
  if (value.mode === 'discovery') {
    return { text: [reflection, question].filter(Boolean).join('\n\n'), citations: [], evidenceStatus: 'no_support' };
  }
  let answer = dialogue ? '' : value.answer.trim().replace(/\u2014/g, ', ').replace(/\*\*/g, '')
    .replace(/\[\d+(?:,\s*PDF\s+p\.?\s*\d+)?\]/gi, '');
  if (answer.length > 6500) throw new Error('Response is too long');
  const latest = messages.filter(message => message.role === 'user').at(-1)?.content || '';
  const available = evidenceOptions(sources), evidence = [], citations = [], seen = new Set();
  let rejectedEvidence = false;
  for (const id of value.evidence.slice(0, 2)) {
    const option = available.find(option => option.id === id);
    if (!option) { rejectedEvidence = true; continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    evidence.push(`“${option.quote}” [${option.source}, PDF p. ${option.page}]`);
    if (!citations.includes(option.source)) citations.push(option.source);
  }
  // The renderer alone emits reference citations. Free text cannot assert page numbers,
  // source provenance or principle codes without an appropriate curriculum overview.
  const mentionedSections = answer.match(SECTION_CLAIM) || [];
  const overviewSections = new Set(overview?.modules.flatMap(module => module.lessons.map(lesson => lesson.code.toLowerCase())) || []);
  if (PAGE_CLAIM.test(answer) || (!overview && (ATTRIBUTION.test(answer) || mentionedSections.length))
    || (overview && mentionedSections.some(code => !overviewSections.has(code.toLowerCase())))) answer = '';
  if (!dialogue && !answer) throw new Error('Missing answer');
  const parts = [];
  if (reflection) parts.push(reflection);
  if (answer) parts.push(answer);
  if (question) parts.push(question);
  if (evidence.length) parts.push('Reference evidence\n' + evidence.join('\n\n'));
  else if (!dialogue && overview) parts.push(`Source: Velli’s curriculum outline of the Operator’s Primer (${overview.moduleCount} modules, ${overview.lessonCount} lessons).`);
  else if (!dialogue && knowledgeUnavailable) parts.push('The reference library was unavailable, so I could not verify source passages.');
  else if (rejectedEvidence || (!dialogue && (sources.length || /\b(?:primer|reference library|PDF|F\d{1,2}[ab]?\.\d{1,2})\b/i.test(latest)))) parts.push('I could not verify a supporting passage for this answer.');
  return { text: parts.join('\n\n'), citations,
    evidenceStatus: evidence.length ? 'quotes_checked' : rejectedEvidence ? 'quotes_rejected' : 'no_support' };
}
