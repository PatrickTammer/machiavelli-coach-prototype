// The model selects literal evidence. The server owns all citation metadata.
const text = { type: 'string' };
export const COACHING_RESPONSE_FORMAT = { type: 'json_schema', json_schema: {
  name: 'grounded_coaching', strict: true, schema: {
    type: 'object', additionalProperties: false,
    properties: { assessment: text, action: text, script: text, question: text,
      evidence: { type: 'array', items: { type: 'object', additionalProperties: false,
        properties: { source: { type: 'integer' }, page: { type: 'integer' }, quote: text },
        required: ['source', 'page', 'quote'] } } },
    required: ['assessment', 'action', 'script', 'question', 'evidence']
  }
} };
const normalize = value => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const SOURCE_CLAIM = /\b(?:the primer|the operator['’]s primer|the (?:source|resource|reference|document|passage) (?:says|recommends|suggests|states|supports)|according to|PDF\s+p(?:age)?|F\d{1,2}[ab]?\.\d{1,2})\b|\[\d+\]/i;
function suggestion(value, max) {
  if (typeof value !== 'string' || value.length > max || SOURCE_CLAIM.test(value)) return '';
  return value.trim().replace(/\u2014/g, ', ').replace(/\*\*/g, '');
}

export function renderCoachingResponse(raw, sources) {
  if (typeof raw !== 'string' || raw.length > 16000) throw new Error('Invalid coaching response');
  const value = JSON.parse(raw);
  if (!value || Array.isArray(value) || !['assessment', 'action', 'script', 'question'].every(key => typeof value[key] === 'string') || !Array.isArray(value.evidence)) throw new Error('Invalid coaching response');
  const assessment = suggestion(value.assessment, 900), action = suggestion(value.action, 1200);
  const script = suggestion(value.script, 700), question = suggestion(value.question, 350);
  if (!action && !question) throw new Error('Missing constructive next step');
  const evidence = [], citations = [], seen = new Set();
  let rejectedEvidence = false;
  for (const item of value.evidence.slice(0, 2)) {
    const source = sources.find(source => source.number === item?.source);
    const quote = typeof item?.quote === 'string' ? normalize(item.quote) : '';
    const block = source?.pageBlocks?.find(block => block.page === item.page && normalize(block.text).includes(quote));
    // The quote must actually occur on the cited physical page, not merely in the document.
    if (!block || quote.length < 25 || quote.length > 350 || /\u2014/.test(quote) || /^(?:F\d{1,2}[ab]?\.\d{1,2}\s*[-:]|PRINCIPLE:|MECHANISM:|CASE:|OPERATING RULE:)/i.test(quote)) { rejectedEvidence = true; continue; }
    const key = `${item.source}:${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    evidence.push(`“${quote}” [${source.number}, PDF p. ${item.page}]`);
    if (!citations.includes(source.number)) citations.push(source.number);
  }
  const parts = [];
  if (assessment) parts.push(assessment);
  if (evidence.length) parts.push('Reference evidence\n' + evidence.join('\n\n'));
  else parts.push('I could not verify a supporting passage for this answer. The advice below is general coaching.');
  if (action) parts.push('Suggested next step\n' + action);
  if (script) parts.push('You could say:\n' + script);
  if (question) parts.push(question);
  return { text: parts.join('\n\n'), citations,
    evidenceStatus: evidence.length ? 'quotes_checked' : rejectedEvidence ? 'quotes_rejected' : 'no_support' };
}
