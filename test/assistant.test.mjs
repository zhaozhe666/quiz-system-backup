import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../assistant.js', import.meta.url), 'utf8');

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.classList = { contains: () => false };
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
}

for (const status of ['failed', 'error', 'cancelled', 'stopped']) {
  test(`restoring a ${status} reply allows initialization and repeated refresh`, async () => {
    const requests = [];
    const document = {
      body: null,
      cookie: '',
      createElement: () => new Element(),
      createTextNode: (text) => ({ textContent: text }),
      querySelector: () => null,
      addEventListener() {},
    };
    const context = vm.createContext({
      document,
      window: { addEventListener() {} },
      localStorage: { getItem: () => null },
      navigator: { onLine: true },
      Headers,
      fetch: async (url) => {
        requests.push(url);
        const payloads = {
          '/api/bootstrap': { activeSessionId: 'session-1', activeExamId: null },
          '/api/sessions': { sessions: [{ id: 'session-1', title: 'History' }] },
          '/api/sessions/session-1/messages': { messages: [
            { id: 'user-1', role: 'user', content: 'Explain TCP', status: 'complete' },
            { id: 'reply-1', role: 'assistant', content: '', status },
          ] },
        };
        assert.ok(url in payloads, `unexpected request ${url}`);
        return { ok: true, json: async () => payloads[url] };
      },
    });
    // Expose the closure only in this evaluated test copy, without starting the page.
    const instrumented = source.replace('  if (document.body) init();', `
      globalThis.assistantTest = { state, refreshServerState, setUi(value) { ui = value; } };
      if (document.body) init();`);
    vm.runInContext(instrumented, context);
    document.body = new Element();
    const ui = Object.fromEntries([
      'launcher', 'enabled', 'title', 'question', 'history', 'hideButton', 'hiddenRow', 'hiddenHistory', 'restoreButton', 'status', 'examLock',
      'input', 'send', 'newButton', 'navPrev', 'navNext', 'quick', 'stop', 'counter', 'messages',
    ].map((name) => [name, new Element()]));
    const assistant = context.assistantTest;
    assistant.setUi(ui);
    assistant.state.open = true;
    ui.input.value = 'Another question';

    for (let refresh = 0; refresh < 2; refresh += 1) {
      await assistant.refreshServerState();
      assert.equal(assistant.state.bootstrapLoaded, true);
      assert.equal(assistant.state.loading, false);
      assert.equal(ui.examLock.hidden, true);
      assert.equal(ui.input.disabled, false);
      assert.equal(ui.send.disabled, false);
      assert.equal(ui.messages.children.length, 2);
      const retry = ui.messages.children[1].children.find((child) => child.dataset?.qaiRetry);
      assert.equal(retry?.dataset.qaiRetry, 'user-1');
    }
    assert.equal(requests.length, 6);
  });
}

function sessionVisibilityHarness(storage = new Map(), fetchImpl = async () => { throw new Error('unexpected request'); }) {
  const requests = [];
  const storageApi = {
    getItem: (key) => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, value),
  };
  const document = { body: null, addEventListener() {} };
  const context = vm.createContext({
    document,
    window: { addEventListener() {} },
    localStorage: storageApi,
    navigator: { onLine: true },
    Headers,
    fetch: async (url, init = {}) => { requests.push({ url, method: init.method || 'GET' }); return fetchImpl(url, init); },
  });
  const instrumented = source.replace('  if (document.body) init();', '\n    globalThis.assistantTest = { state, refreshServerState, hideSessionLocally, restoreSessionLocally, visibleSessions, onExamState };\n    if (document.body) init();');
  vm.runInContext(instrumented, context);
  return { assistant: context.assistantTest, requests, storage, document };
}

test('hiding and restoring a session persists only local visibility and sends no server request', () => {
  const harness = sessionVisibilityHarness();
  const { state, hideSessionLocally, restoreSessionLocally, visibleSessions } = harness.assistant;
  state.sessions = [
    { id: 'session-old', title: 'Old', updatedAt: '2026-01-01' },
    { id: 'session-new', title: 'New', updatedAt: '2026-02-01' },
  ];
  state.sessionId = 'session-new';

  const result = hideSessionLocally('session-new');
  assert.equal(result.ok, true);
  assert.equal(state.sessionId, 'session-old');
  assert.deepEqual(Array.from(visibleSessions(), (session) => session.id), ['session-old']);
  assert.equal(harness.storage.get('networkQuizSystem.aiAssistant.hiddenSessions.v1'), '["session-new"]');
  assert.deepEqual(harness.requests, []);
  const persisted = sessionVisibilityHarness(harness.storage);
  assert.equal(persisted.assistant.state.hiddenSessionIds.has('session-new'), true);

  assert.equal(restoreSessionLocally('session-new'), true);
  assert.deepEqual(Array.from(visibleSessions(), (session) => session.id), ['session-old', 'session-new']);
  assert.deepEqual(harness.requests, []);
  const reloaded = sessionVisibilityHarness(harness.storage);
  assert.equal(reloaded.assistant.state.hiddenSessionIds.has('session-new'), false);
});

test('a hidden server-active session is omitted after refresh without changing server activation', async () => {
  const storage = new Map([['networkQuizSystem.aiAssistant.hiddenSessions.v1', '["session-hidden"]']]);
  const payloads = {
    '/api/bootstrap': { activeSessionId: 'session-hidden', activeExamId: null },
    '/api/sessions': { activeSessionId: 'session-hidden', sessions: [
      { id: 'session-hidden', title: 'Hidden' },
      { id: 'session-visible', title: 'Visible' },
    ] },
    '/api/sessions/session-visible/messages': { messages: [] },
  };
  const harness = sessionVisibilityHarness(storage, async (url) => {
    assert.ok(url in payloads, 'unexpected request: ' + url);
    return { ok: true, json: async () => payloads[url] };
  });
  harness.document.body = { classList: { contains: () => false } };
  await harness.assistant.refreshServerState(true);
  assert.equal(harness.assistant.state.sessionId, 'session-visible');
  assert.deepEqual(Array.from(harness.assistant.visibleSessions(), (session) => session.id), ['session-visible']);
  assert.equal(harness.requests.some((request) => request.method !== 'GET'), false);
  assert.equal(harness.requests.some((request) => request.url.endsWith('/activate') || request.url.endsWith('/archive')), false);
});

test('definitive inactive exam events clear stale fail-closed assistant locks', () => {
  const harness = sessionVisibilityHarness();
  const { state, onExamState } = harness.assistant;
  state.bootstrapLoaded = true;
  state.examUnresolved = true;
  state.exam = { status: 'unknown', examId: null, confirmed: false };

  onExamState({ detail: { status: 'config', examId: null, active: false, confirmed: false } });
  assert.equal(state.examUnresolved, false);
  assert.equal(state.activeExamId, null);

  onExamState({ detail: { status: 'inProgress', examId: 'exam-ongoing', active: true, confirmed: false } });
  assert.equal(state.examUnresolved, true);
  assert.equal(state.activeExamId, 'exam-ongoing');

  onExamState({ detail: { status: 'notExam', examId: null, active: false, confirmed: false } });
  assert.equal(state.examUnresolved, false);
  assert.equal(state.activeExamId, null);
});

function markdownContext() {
  const start = source.indexOf('  function renderRestrictedMarkdown(');
  const end = source.indexOf('  function deepFreeze(', start);
  const context = vm.createContext({
    document: {
      createElement: (tagName) => Object.assign(new Element(), { tagName }),
      createTextNode: (textContent) => ({ textContent }),
    },
    location: { origin: 'http://localhost' },
    URL,
    container: new Element(),
    input: '',
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}

function renderMarkdown(context, input) {
  context.input = input;
  context.container.replaceChildren();
  vm.runInContext('renderRestrictedMarkdown(container, input)', context, { timeout: 250 });
  return context.container.children;
}

test('partial and deeply indented headings always finish rendering', () => {
  const context = markdownContext();
  for (const marker of ['#', '##', '###', '####']) {
    for (const indent of ['', ' ', '   ', '    ', '\t']) {
      const input = `${indent}${marker} `;
      assert.equal(renderMarkdown(context, input).length, 1, JSON.stringify(input));
      assert.equal(renderMarkdown(context, `${input}Title`).length, 1);
    }
  }
});

test('every streamed prefix of a Markdown answer renders without blocking', () => {
  const context = markdownContext();
  const answer = '## 提示\n\n请检查 **表格层级**。\n\n```html\n<table><tr><td>内容</td></tr></table>\n```\n\n1. 先看行标签。\n   - 再看单元格。\n\n> 注意嵌套。\n\n    ## 缩进标题\n\n[参考](https://example.com)\n\n---\n';
  for (let length = 1; length <= answer.length; length += 1) {
    renderMarkdown(context, answer.slice(0, length));
  }
  const nodes = renderMarkdown(context, answer);
  assert.equal(nodes[0].tagName, 'h2');
  assert.ok(nodes.some((node) => node.tagName === 'pre'));
  assert.ok(nodes.some((node) => node.tagName === 'ol'));
  assert.ok(nodes.some((node) => node.tagName === 'ul'));
  assert.ok(nodes.some((node) => node.tagName === 'blockquote'));
  assert.ok(nodes.some((node) => node.tagName === 'hr'));
});

function composerHarness(desktop = true) {
  let submissions = 0;
  const context = vm.createContext({
    window: { matchMedia: () => ({ matches: desktop }) },
    ui: { form: { requestSubmit: () => { submissions += 1; } } },
  });
  const start = source.indexOf('  function onComposerKeyDown(');
  const end = source.indexOf('  function movableViewport(', start);
  vm.runInContext(source.slice(start, end), context);
  return {
    press(overrides = {}) {
      let prevented = false;
      context.onComposerKeyDown({ key: 'Enter', preventDefault: () => { prevented = true; }, ...overrides });
      return { prevented, submissions };
    },
  };
}

test('desktop Enter submits while Shift+Enter and IME confirmation preserve input', () => {
  const harness = composerHarness();
  assert.deepEqual(harness.press({ shiftKey: true }), { prevented: false, submissions: 0 });
  assert.deepEqual(harness.press({ isComposing: true }), { prevented: false, submissions: 0 });
  assert.deepEqual(harness.press({ keyCode: 229 }), { prevented: false, submissions: 0 });
  assert.deepEqual(harness.press({ key: 'a' }), { prevented: false, submissions: 0 });
  assert.deepEqual(harness.press(), { prevented: true, submissions: 1 });
  assert.deepEqual(composerHarness(false).press(), { prevented: false, submissions: 0 });
});

test('AI panel resize respects minimum size and stays inside the viewport', () => {
  const start = source.indexOf('  function clampPanelSize(');
  const end = source.indexOf('  function savePanelSize(', start);
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  const minimum = JSON.parse(JSON.stringify(context.clampPanelSize(100, 100, { left: 0, top: 0, width: 1024, height: 768 })));
  assert.deepEqual(minimum, { width: 360, height: 360 });
  const bounded = JSON.parse(JSON.stringify(context.clampPanelSize(900, 900, { left: 10, top: 20, width: 700, height: 500 }, 100, 60)));
  assert.deepEqual(bounded, { width: 602, height: 452 });
});

test('AI panel presets offer four bounded steps with nearest-level detection', () => {
  const start = source.indexOf('  function clampPanelSize(');
  const end = source.indexOf('  function savePanelSize(', start);
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  const presets = JSON.parse(JSON.stringify(context.panelSizePresets({ left: 0, top: 0, width: 1024, height: 768 }, true)));
  assert.deepEqual(presets.map((preset) => preset.label), ['紧凑', '标准', '宽屏', '最大']);
  assert.ok(presets.every((preset) => preset.width <= 760 && preset.height <= 752));
  assert.ok(presets[0].width < presets[1].width && presets[1].width < presets[2].width && presets[2].width < presets[3].width);
  assert.equal(context.nearestPanelPresetIndex(presets[2], presets), 2);
});

test('movable assistant stays inside the visible viewport after resize and keyboard changes', () => {
  const element = { style: {}, getBoundingClientRect: () => ({ width: 200, height: 120 }) };
  const context = vm.createContext({ element });
  const start = source.indexOf('  function placeMovable(');
  const end = source.indexOf('  function fitMovableUi(', start);
  vm.runInContext(source.slice(start, end), context);
  context.placeMovable(element, -500, 900, { left: 0, top: 0, width: 390, height: 360 });
  assert.deepEqual(element.style, { left: '8px', top: '232px', right: 'auto', bottom: 'auto' });
  context.placeMovable(element, 900, -500, { left: 20, top: 80, width: 320, height: 240 });
  assert.deepEqual(element.style, { left: '132px', top: '88px', right: 'auto', bottom: 'auto' });
});
