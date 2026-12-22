// The server owns quotation text, page numbers and citation metadata.
const text = { type: 'string' };
export const COACHING_RESPONSE_FORMAT = { type: 'json_schema', json_schema: {
  name: 'grounded_coaching', strict: true, schema: {
    type: 'object', additionalProperties: false,
    properties: { assessment: text, action: text, script: text, question: text,
      evidence: { type: 'array', items: { type: 'string' } } },
    required: ['assessment', 'action', 'script', 'question', 'evidence']
  }
} };
const normalize = value => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const SOURCE_CLAIM = /\b(?:the primer|the operator['’]s primer|the (?:source|resource|reference|document|passage) (?:says|recommends|suggests|states|supports)|according to|PDF\s+p(?:age)?|F\d{1,2}[ab]?\.\d{1,2})\b|\[\d+\]/i;
const UNSUPPORTED_ATTRIBUTION = /\b(?:the (?:operator['’]s )?primer|the (?:source|resource|reference|document|passage)) (?:\w+ ){0,2}(?:says|recommends|suggests|states|supports|argues|teaches)\b|\baccording to (?:the )?(?:primer|operator['’]s primer|source|document|reference)\b/i;
function suggestion(value, max) {
  if (typeof value !== 'string' || value.length > max || SOURCE_CLAIM.test(value)) return '';
  return value.trim().replace(/\u2014/g, ', ').replace(/\*\*/g, '');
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
  if (!value || Array.isArray(value) || !['assessment', 'action', 'script', 'question'].every(key => typeof value[key] === 'string') || !Array.isArray(value.evidence)) throw new Error('Invalid coaching response');
  const assessment = suggestion(value.assessment, 900);
  let action = value.action.trim().replace(/\u2014/g, ', ').replace(/\*\*/g, '')
    .replace(/\[\d+(?:,\s*PDF\s+p\.?\s*\d+)?\]/gi, '');
  const script = suggestion(value.script, 700), question = suggestion(value.question, 350);
  if (action.length > 6500) throw new Error('Response is too long');
  const latest = messages.filter(message => message.role === 'user').at(-1)?.content || '';
  if (action && /\bthis week\b/i.test(latest) && !/\bthis week\b/i.test(action)) action = 'This week, ' + action[0].toLowerCase() + action.slice(1);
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
  if (!overview && !evidence.length && UNSUPPORTED_ATTRIBUTION.test(action)) action = '';
  if (!action && !question) throw new Error('Missing answer');
  const parts = [];
  if (assessment) parts.push(assessment);
  if (action) parts.push(action);
  if (script) parts.push('You could say:\n' + script);
  if (question) parts.push(question);
  if (evidence.length) parts.push('Reference evidence\n' + evidence.join('\n\n'));
  else if (overview) parts.push(`Source: Velli’s curriculum outline of the Operator’s Primer (${overview.moduleCount} modules, ${overview.lessonCount} lessons).`);
  else if (knowledgeUnavailable) parts.push('The reference library was unavailable, so I could not verify source passages.');
  else if (sources.length || rejectedEvidence || /\b(?:primer|reference library|PDF|F\d{1,2}[ab]?\.\d{1,2})\b/i.test(latest)) parts.push('I could not verify a supporting passage for this answer.');
  return { text: parts.join('\n\n'), citations,
    evidenceStatus: evidence.length ? 'quotes_checked' : rejectedEvidence ? 'quotes_rejected' : 'no_support' };
}
