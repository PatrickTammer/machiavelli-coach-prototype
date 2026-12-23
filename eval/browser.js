import { retrieveKnowledge } from '../lib/knowledge-v2.js';
import { retrieveKnowledge as legacy } from '../lib/knowledge.js';
import { runBenchmark } from './benchmark.js';
const button = document.querySelector('#run'), status = document.querySelector('#status'), output = document.querySelector('#results');
button.addEventListener('click', async () => {
  button.disabled = true; output.textContent = '';
  try {
    const session = await window.MachiavelliAuth.getSession();
    if (!session) { window.MachiavelliAuth.requireSignIn(); throw new Error('Sign in to run.'); }
    const cases = await (await fetch('./eval/scenarios.json')).json();
    const options = { url: window.MACHIAVELLI_SUPABASE_URL,
      headers: { apikey: window.MACHIAVELLI_SUPABASE_ANON_KEY, Authorization: `Bearer ${session.accessToken}` }, fetchImpl: fetch };
    const reports = {};
    for (const [name, retrieve] of [['baseline', legacy], ['improved', retrieveKnowledge]]) {
      reports[name] = await runBenchmark(cases, messages => retrieve({ ...options, messages, signal: AbortSignal.timeout(15000) }),
        (result, done, total) => { status.textContent = `${name}: ${done}/${total}`;
          output.textContent += `${name} ${result.id}: ${result.actual.join(', ') || '(no evidence)'} ${result.top3 ? 'PASS' : 'REVIEW'}\n`; });
    }
    output.textContent += '\n' + JSON.stringify(reports, null, 2);
    status.textContent = `Complete. Baseline: relevant top 3 ${reports.baseline.relevantAt3}, abstentions ${reports.baseline.abstentions}. Improved: relevant top 3 ${reports.improved.relevantAt3}, abstentions ${reports.improved.abstentions}.`;
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
