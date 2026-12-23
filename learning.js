(() => {
  const { modules, lessons } = window.MACHIAVELLI_CURRICULUM;
  const byCode = new Map(lessons.map(lesson => [lesson.code, lesson]));
  const byModule = new Map(modules.map(module => [module.code, module]));
  const steps = ['learn', 'reflect', 'apply'];
  const fields = ['reflect-situation', 'reflect-reaction', 'reflect-review', 'action', 'when', 'success'];
  const $ = id => document.getElementById(id);
  const setText = (id, text) => { $(id).textContent = text; };
  let activeLesson = lessons[0];
  let activeStep = 'learn';
  let activeVideo = 0;
  let activeView = 'home';
  let accountId = null;
  let completed = new Set();
  let drafts = new Map();
  let focusModules = null;
  const focusAreas = [
    { title: 'Organizational intelligence', question: 'Understand how power and decisions flow through your organization?', modules: ['M1', 'M3'] },
    { title: 'Reading people', question: "Better understand people's motivations and reactions?", modules: ['M2'] },
    { title: 'Strategic relationships', question: 'Build stronger networks, alliances and sponsorship?', modules: ['M4'] },
    { title: 'Influence and communication', question: 'Become more persuasive and influential?', modules: ['M5'] },
    { title: 'Negotiation', question: 'Become a more effective negotiator?', modules: ['M6a', 'M6b'] },
    { title: 'Navigating difficult people', question: 'Better recognize and handle manipulative behavior?', modules: ['M7a', 'M7b'] },
    { title: 'Reputation', question: 'Improve how others perceive your contributions?', modules: ['M8'] },
    { title: 'Career advancement', question: 'Position yourself for promotions and greater responsibility?', modules: ['M9'] },
    { title: 'Leadership', question: 'Become more effective at leading organizations?', modules: ['M10'] }
  ];
  const progressKey = id => `machiavelli:learning-progress:${id}`;
  const completionKey = (id, code) => `${progressKey(id)}:${code}`;
  const focusKey = id => `machiavelli:learning-focus:${id}`;
  const draftKey = id => `machiavelli:learning-drafts:${id}`;

  function readProgress(id) {
    if (!id) return new Set();
    const result = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(progressKey(id)) || '[]');
      if (Array.isArray(saved)) for (const code of saved) if (byCode.has(code)) result.add(code);
    } catch { /* A malformed legacy value does not prevent reading newer completion keys. */ }
    try {
      for (const lesson of lessons) if (localStorage.getItem(completionKey(id, lesson.code)) === '1') result.add(lesson.code);
    } catch { /* Progress is still available in this page. */ }
    return result;
  }

  function saveProgress(code) {
    if (!accountId) return false;
    try { localStorage.setItem(completionKey(accountId, code), '1'); return true; }
    catch { toast('Your progress could not be saved on this device.'); return false; }
  }

  function readDrafts(id) {
    if (!id) return new Map();
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey(id)) || '[]');
      return new Map(saved.filter(entry => Array.isArray(entry) && byCode.has(entry[0]) && entry[1] && typeof entry[1] === 'object'));
    } catch { return new Map(); }
  }

  function readFocus(id) {
    if (!id) return null;
    try {
      const saved = JSON.parse(localStorage.getItem(focusKey(id)) || 'null');
      const valid = Array.isArray(saved) ? saved.filter(code => byModule.has(code)) : [];
      return valid.length ? new Set(valid) : null;
    } catch { return null; }
  }

  function setFocus(selected) {
    focusModules = selected;
    if (accountId) {
      try { localStorage.setItem(focusKey(accountId), JSON.stringify(selected ? [...selected] : null)); }
      catch { toast('Your focus areas could not be saved on this device.'); }
    }
  }

  function focusedLessons() {
    return focusModules ? lessons.filter(lesson => focusModules.has(lesson.module)) : lessons;
  }

  function nextLesson() {
    const available = focusedLessons();
    return available.find(lesson => !completed.has(lesson.code)) || available[0];
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderPath() {
    const container = $('path-modules');
    const openGroups = new Set([...container.querySelectorAll('details[open]')].map(item => item.dataset.module));
    const next = nextLesson();
    const available = focusedLessons();
    const done = available.filter(lesson => completed.has(lesson.code)).length;
    const allDone = done === available.length;
    const progress = `${done} of ${available.length} lessons complete`;
    const percent = `${done / available.length * 100}%`;
    setText('path-progress-label', allDone ? 'Learning path complete' : `Up next · ${next.code}`);
    setText('path-next-title', allDone ? 'Review any lesson' : next.title);
    setText('path-next-description', allDone ? 'Revisit a lesson whenever you want to practise it again.' : byModule.get(next.module).title);
    setText('path-progress-count', progress);
    setText('path-overview', focusModules ? `${focusModules.size} of ${modules.length} modules active · ${available.length} lessons in your focused path`
      : `${modules.length} modules · ${lessons.length} lessons in the Primer’s original order`);
    setText('path-resume', allDone ? 'Review first lesson' : done ? 'Continue learning' : 'Start first lesson');
    $('path-progress-bar').style.width = percent;
    $('sidebar-progress-bar').style.width = percent;
    setText('sidebar-progress-text', progress);
    setText('sidebar-lesson-title', allDone ? 'Learning path complete' : next.title);
    setText('home-lesson-meta', `Module ${next.module} · Section ${next.code}`);
    setText('home-lesson-title', next.title);
    setText('home-lesson-description', next.principle);
    setText('home-path-count', `${modules.length} modules · ${lessons.length} lessons`);
    container.replaceChildren();

    for (const module of modules) {
      const items = lessons.filter(lesson => lesson.module === module.code);
      if (focusModules && !focusModules.has(module.code)) {
        const group = element('div', 'module-group inactive');
        group.dataset.module = module.code;
        const row = element('div', 'module-inactive-row');
        const description = element('div', 'module-summary');
        description.append(element('strong', '', module.title), element('p', '', module.description));
        row.append(element('span', 'module-code', module.code), description, element('span', 'module-count', 'Maybe later'));
        group.append(row);
        container.append(group);
        continue;
      }
      const group = element('details', 'module-group');
      group.dataset.module = module.code;
      group.open = module.code === next.module || openGroups.has(module.code);
      const summary = element('summary');
      const description = element('div', 'module-summary');
      description.append(element('strong', '', module.title), element('p', '', module.description));
      const count = items.filter(lesson => completed.has(lesson.code)).length;
      summary.append(element('span', 'module-code', module.code), description,
        element('span', 'module-count', `${count}/${items.length}`), element('span', 'module-chevron', '›'));
      summary.setAttribute('aria-label', `${module.code} ${module.title}, ${count} of ${items.length} complete`);
      const list = element('div', 'module-lessons');
      for (const lesson of items) {
        const isDone = completed.has(lesson.code);
        const isNext = lesson.code === next.code && !allDone;
        const row = element('button', `week-row lesson-link${isNext ? ' current' : ''}${isDone ? ' done' : ''}`);
        row.type = 'button';
        row.dataset.lesson = lesson.code;
        const copy = element('div', 'week-copy');
        copy.append(element('strong', '', lesson.title), element('p', '', lesson.videos.length ? 'Video · Learn · Reflect · Apply' : 'Learn · Reflect · Apply · Video coming soon'));
        row.append(element('span', 'week-num', lesson.code), copy,
          element('span', 'week-action', isDone ? '✓ Review' : isNext ? 'Start →' : 'Open →'));
        row.setAttribute('aria-label', `${isDone ? 'Review' : 'Open'} ${lesson.code} ${lesson.title}`);
        list.append(row);
      }
      group.append(summary, list);
      container.append(group);
    }
  }

  function captureDraft() {
    if (!accountId) return;
    drafts.set(activeLesson.code, Object.fromEntries(fields.map(id => [id, $(id).value])));
    try { sessionStorage.setItem(draftKey(accountId), JSON.stringify([...drafts])); }
    catch { /* The draft remains available while this page is open. */ }
  }

  function loadDraft() {
    const defaults = { 'reflect-situation': '', 'reflect-reaction': '', 'reflect-review': '',
      action: activeLesson.action, when: '', success: activeLesson.outcome };
    const values = drafts.get(activeLesson.code) || defaults;
    for (const id of fields) $(id).value = typeof values[id] === 'string' ? values[id] : defaults[id];
  }

  function syncVideo() {
    const video = activeLesson.videos[activeVideo];
    const player = $('lesson-video');
    if (!video || activeView !== 'lesson' || activeStep !== 'learn') {
      player.removeAttribute('src');
      return;
    }
    const src = `https://drive.google.com/file/d/${video.id}/preview`;
    if (player.getAttribute('src') !== src) player.src = src;
    player.title = `${activeLesson.code} · ${video.title}`;
    $('video-link').href = `https://drive.google.com/file/d/${video.id}/view`;
    setText('video-caption', `${video.title} · ${video.duration}`);
    for (const button of $('video-alternatives').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.video) === activeVideo));
    }
  }

  function renderVideos() {
    const videos = activeLesson.videos;
    $('explainer-wrap').hidden = videos.length === 0;
    $('video-pending').hidden = videos.length > 0;
    const alternatives = $('video-alternatives');
    alternatives.hidden = videos.length <= 1;
    alternatives.replaceChildren();
    if (videos.length > 1) {
      alternatives.append(element('span', '', 'Video versions'));
      videos.forEach((video, index) => {
        const label = index === 0 ? 'Main explainer' : video.role === 'supplement' ? 'Module overview' : `Alternate ${index}`;
        const button = element('button', '', `${label} · ${video.duration}`);
        button.type = 'button';
        button.dataset.video = String(index);
        button.title = video.title;
        button.setAttribute('aria-label', `Play ${video.title}, ${video.duration}`);
        button.setAttribute('aria-pressed', String(index === activeVideo));
        alternatives.append(button);
      });
    }
    syncVideo();
  }

  function renderLesson() {
    const lesson = activeLesson;
    const focused = focusedLessons();
    const available = focused.includes(lesson) ? focused : lessons;
    setText('lesson-meta', `Module ${lesson.module} · Section ${lesson.code} · Lesson ${available.indexOf(lesson) + 1} of ${available.length}`);
    setText('lesson-title', lesson.title);
    setText('lesson-module-title', byModule.get(lesson.module).title);
    setText('lesson-principle', lesson.principle);
    setText('lesson-mechanism', lesson.mechanism);
    setText('example-label', lesson.code === 'F2.9' ? 'Example scenario' : 'Example from the Primer');
    setText('lesson-example', lesson.example);
    setText('lesson-rule', lesson.rule);
    setText('lesson-limits', lesson.limits);
    const [first, last] = lesson.pages;
    setText('lesson-source', `The Operator’s Primer · ${lesson.code} · ${first === last ? `p. ${first}` : `pp. ${first}-${last}`}`);
    setText('reflect-prompt', lesson.reflect);
    setText('apply-principle', lesson.rule);
    setText('finish-lesson', completed.has(lesson.code) ? 'Finish review' : 'Finish lesson');
    loadDraft();
    renderVideos();
  }

  function selectStep(step, focus = false) {
    if (!steps.includes(step)) return;
    activeStep = step;
    for (const item of steps) {
      const selected = item === step;
      $(`step-${item}`).setAttribute('aria-selected', String(selected));
      $(`step-${item}`).tabIndex = selected ? 0 : -1;
      $(`panel-${item}`).hidden = !selected;
    }
    syncVideo();
    if (focus) $(`step-${step}`).focus();
    if (activeView === 'lesson') window.scrollTo({top: 0, behavior: 'smooth'});
  }

  function openLesson(code, allowOutsideFocus = false) {
    const lesson = byCode.get(code);
    if (!lesson || (!allowOutsideFocus && focusModules && !focusModules.has(lesson.module))) return;
    captureDraft();
    activeLesson = lesson;
    activeVideo = 0;
    activeStep = 'learn';
    renderLesson();
    selectStep('learn');
    showView('lesson');
  }

  function openReference(code) {
    if (code === 'path') { showView('path'); return; }
    const lesson = byCode.get(code) || lessons.find(item => item.module === code);
    if (lesson) openLesson(lesson.code, true);
  }

  function openLinkedReference() {
    if (!accountId) return;
    if (location.hash === '#learning-path') openReference('path');
    else if (location.hash.startsWith('#learning-')) openReference(location.hash.slice('#learning-'.length));
  }

  function onViewChange(view) {
    if (activeView === 'lesson' && view !== 'lesson') captureDraft();
    activeView = view;
    if (view === 'path' || view === 'home') renderPath();
    if (view === 'focus') renderFocusQuestions();
    syncVideo();
  }

  function renderFocusQuestions() {
    const container = $('focus-questions');
    container.replaceChildren();
    setText('focus-status', '');
    for (const [index, area] of focusAreas.entries()) {
      const label = element('label', 'focus-option');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'focus-area';
      checkbox.value = String(index);
      checkbox.checked = Boolean(focusModules && area.modules.every(code => focusModules.has(code)));
      const copy = element('span');
      copy.append(element('strong', '', area.title), element('span', '', 'Do you want to ' + area.question.charAt(0).toLowerCase() + area.question.slice(1)));
      label.append(checkbox, copy);
      container.append(label);
    }
  }

  $('full-path').addEventListener('click', () => {
    setFocus(null);
    showView('path');
  });
  $('focus-form').addEventListener('submit', event => {
    event.preventDefault();
    const selected = [...$('focus-questions').querySelectorAll('input:checked')];
    if (!selected.length) {
      setText('focus-status', 'Choose at least one focus area to create your path.');
      return;
    }
    setFocus(new Set(selected.flatMap(input => focusAreas[Number(input.value)].modules)));
    showView('path');
  });

  $('path-modules').addEventListener('click', event => {
    const button = event.target.closest('[data-lesson]');
    if (button) openLesson(button.dataset.lesson);
  });
  $('view-lesson').addEventListener('click', event => {
    const stepButton = event.target.closest('[data-step]');
    if (stepButton) selectStep(stepButton.dataset.step, true);
    const videoButton = event.target.closest('[data-video]');
    if (videoButton) { activeVideo = Number(videoButton.dataset.video); syncVideo(); }
  });
  $('view-lesson').querySelector('[role="tablist"]').addEventListener('keydown', event => {
    const index = steps.indexOf(activeStep);
    let target;
    if (event.key === 'ArrowRight') target = steps[(index + 1) % steps.length];
    else if (event.key === 'ArrowLeft') target = steps[(index + steps.length - 1) % steps.length];
    else if (event.key === 'Home') target = steps[0];
    else if (event.key === 'End') target = steps[steps.length - 1];
    else return;
    event.preventDefault();
    selectStep(target, true);
  });
  $('finish-lesson').addEventListener('click', () => {
    completed.add(activeLesson.code);
    const saved = saveProgress(activeLesson.code);
    captureDraft();
    showView('path');
    if (saved) toast(`${activeLesson.code} lesson complete.`);
  });
  window.addEventListener('machiavelli:auth', event => {
    const newId = event.detail?.userId || null;
    if (newId === accountId) return;
    const oldId = accountId;
    if (oldId) {
      try { sessionStorage.removeItem(draftKey(oldId)); } catch {}
    }
    accountId = newId;
    completed = readProgress(newId);
    focusModules = readFocus(newId);
    // A tab may recover its own draft after reload; an account switch clears the previous account.
    drafts = readDrafts(newId);
    activeView = 'home';
    activeLesson = nextLesson();
    activeVideo = 0;
    activeStep = 'learn';
    renderLesson();
    selectStep('learn');
    showView('home');
    openLinkedReference();
  });
  window.addEventListener('hashchange', openLinkedReference);

  for (const field of fields) $(field).addEventListener('input', captureDraft);
  window.addEventListener('storage', event => {
    if (!accountId || !event.key) return;
    if (event.key === progressKey(accountId) || event.key.startsWith(`${progressKey(accountId)}:`)) {
      for (const code of readProgress(accountId)) completed.add(code);
      renderPath();
    } else if (event.key === focusKey(accountId)) {
      focusModules = readFocus(accountId);
      if (activeView === 'path' || activeView === 'home') renderPath();
    }
  });

  window.MachiavelliLearning = Object.freeze({
    openNext: () => openLesson(nextLesson().code),
    openReference,
    onViewChange,
    breadcrumb: () => `${activeLesson.module} · ${activeLesson.code} · ${activeLesson.title}`,
    widgetTitle: type => `${activeLesson.module} · ${activeLesson.code} ${type === 'Reflect' ? 'reflection' : 'apply learning'}`
  });
  renderPath();
  renderLesson();
  selectStep('learn');
})();
