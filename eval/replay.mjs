// Offline corpus replay. The candidate approximation is NOT a Postgres evaluation.
// Use rag-evaluation.html after deployment for actual baseline/v2 RPC results.
import fs from 'node:fs';
import { retrieveKnowledge, stem } from '../lib/knowledge-v2.js';
import { runBenchmark } from './benchmark.js';
const path = process.argv[2];
if (!path) throw new Error('Pass a private corpus JSON path. Never commit the corpus.');
const corpus = JSON.parse(fs.readFileSync(path));
const cases = JSON.parse(fs.readFileSync(new URL('./scenarios.json', import.meta.url)));
const words = text => new Set((text.toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []).map(stem));
const fetchImpl = async (_url, options) => {
  const q = JSON.parse(options.body), terms = q.query_text.split(' OR ').map(stem);
  let rows = corpus.filter(row => q.exact_sections.length ? q.exact_sections.includes(row.section.toLowerCase()) : terms.some(term => words(row.content).has(term)));
  if (q.document_filter) rows = rows.filter(row => row.document_id === q.document_filter);
  rows = rows.map(row => { const h = words(row.section_title), b = words(row.content);
    return { ...row, rank: terms.reduce((sum, term) => sum + (h.has(term) ? 10 : b.has(term) ? 1 : 0), 0) || 1 };
  }).sort((a,b) => b.rank - a.rank).slice(0,24);
  return Response.json(rows);
};
const report = await runBenchmark(cases, messages => retrieveKnowledge({ messages, url:'https://example',headers:{},fetchImpl }));
console.log(JSON.stringify({ mode:'offline lexical approximation, not live Postgres', ...report },null,2));
