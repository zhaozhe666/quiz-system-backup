import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('exam request IDs work when crypto.randomUUID is unavailable', () => {
  const start = source.indexOf('function createRequestId() {');
  const end = source.indexOf('\nfunction loadProgress()', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ crypto: { getRandomValues(bytes) { bytes.fill(7); return bytes; } } });
  vm.runInContext(source.slice(start, end), context);
  const id = context.createRequestId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(!source.includes('crypto.randomUUID()'));
});

test('random question order can be toggled back to the original question-bank order', () => {
  const questions = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];
  const state = { shuffledIds: ['q3', 'q1', 'q2'], keepVisibleId: 'q3', keepVisibleIds: new Set(['q3']), index: 2 };
  const calls = [];
  const context = vm.createContext({
    state,
    currentQuestions: () => questions,
    currentQuestion: () => questions[state.index],
    resetPosition: () => { state.index = 0; calls.push('reset'); },
    render: () => calls.push('render'),
    persistPracticeLocation: (question) => calls.push({ savedQuestionId: question?.id, shuffledIds: state.shuffledIds }),
    announceStatus: (message, kind) => calls.push({ message, kind }),
  });
  const start = source.indexOf('function shuffleCurrentQuestions() {');
  const end = source.indexOf('\nfunction shuffleArray(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  context.shuffleCurrentQuestions();
  assert.equal(state.shuffledIds, null);
  assert.equal(state.index, 0);
  assert.equal(state.keepVisibleId, null);
  assert.equal(state.keepVisibleIds.size, 0);
  assert.deepEqual(calls[0], 'reset');
  assert.deepEqual(calls[2], { savedQuestionId: 'q1', shuffledIds: null });
  assert.match(calls[3].message, /恢复题库原始顺序/);
  assert.ok(source.includes('state.shuffledIds ? "恢复原顺序" : "随机题序"'));
});
