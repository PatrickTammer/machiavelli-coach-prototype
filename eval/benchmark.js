export async function runBenchmark(cases, retrieve, onResult = () => {}) {
  const results = [];
  for (const scenario of cases) {
    const messages = scenario.messages || [{ role: 'user', content: scenario.prompt }];
    const sources = await retrieve(messages);
    const actual = sources.map(source => source.section);
    const expected = scenario.expected;
    const top1 = expected.length ? expected.includes(actual[0]) : actual.length === 0;
    const top3 = expected.length ? actual.some(section => expected.includes(section)) : actual.length === 0;
    const result = { id: scenario.id, expected, actual, top1, top3, noSupport: expected.length === 0 };
    results.push(result); onResult(result, results.length, cases.length);
  }
  const supported = results.filter(result => !result.noSupport), unsupported = results.filter(result => result.noSupport);
  return { total: results.length, relevantAt1: `${supported.filter(result => result.top1).length}/${supported.length}`,
    relevantAt3: `${supported.filter(result => result.top3).length}/${supported.length}`,
    abstentions: `${unsupported.filter(result => result.top3).length}/${unsupported.length}`, results };
}
