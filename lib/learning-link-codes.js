// Resolve chapter, module and lesson references against the actual curriculum.
// Both new replies and older saved outline replies use this same mapping.
const names = ['one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
const normalized = text => ' ' + text.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';

export function curriculumCodesFromText(text, {modules, lessons}) {
  const codes = new Set();
  const prose = normalized(text);
  const namedModules = modules.filter(module => prose.includes(normalized(module.title)));
  for (const module of namedModules) codes.add(module.code);
  for (const match of text.matchAll(/\bF\d{1,2}[ab]?\.\d{1,2}\b/gi)) {
    const lesson = lessons.find(item => item.code.toLowerCase() === match[0].toLowerCase());
    if (lesson) codes.add(lesson.code);
  }
  for (const match of text.matchAll(/\b(?:chapters?|modules?)\s+(?:m?(\d{1,2}[ab]?)|(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b|\bM(\d{1,2}[ab]?)\b/gi)) {
    const number = (match[1] || match[3] || String(names.indexOf(match[2]?.toLowerCase()) + 1)).toLowerCase();
    const exact = modules.filter(module => module.code.toLowerCase() === `m${number}`);
    const split = modules.filter(module => [`m${number}a`,`m${number}b`].includes(module.code.toLowerCase()));
    const namedParts = split.filter(module => namedModules.includes(module));
    for (const module of exact.length ? exact : namedParts.length ? namedParts : split) codes.add(module.code);
  }
  return [...codes];
}
