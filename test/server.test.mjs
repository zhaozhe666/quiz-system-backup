import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server.mjs';

let app, tempDir, origin, providerCalls = 0, failNext = false, holdNext = false, streamNext = false, lastProviderPayload = null, lastProviderUrl = null;
const contexts = new Map();

function cookiesFrom(response) {
  const rows = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  return rows.map((row) => row.split(';')[0]).filter(Boolean);
}
async function bootstrap(existing = []) {
  const response = await fetch(`${origin}/api/bootstrap`, { headers: existing.length ? { Cookie: existing.join('; ') } : {} });
  assert.equal(response.status, 200);
  return { response, cookies: [...new Set([...existing, ...cookiesFrom(response)])], data: await response.json() };
}
function csrf(cookies) { return decodeURIComponent(cookies.find((c) => c.startsWith('quiz_ai_csrf='))?.split('=').slice(1).join('=') || ''); }
async function request(cookies, method, route, body, headers = {}) {
  const isWrite = !['GET', 'HEAD'].includes(method);
  return fetch(`${origin}/api${route}`, {
    method,
    headers: {
      ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
      ...(isWrite ? { Origin: origin, 'X-CSRF-Token': csrf(cookies) } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
async function json(response) { return response.json(); }
async function waitForGeneration(cookies, generationId, acceptable = ['complete', 'failed', 'cancelled']) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    const response = await request(cookies, 'GET', `/generations/${encodeURIComponent(generationId)}`);
    if (response.ok) {
      const data = await json(response), status = data.assistantMessage?.status;
      if (acceptable.includes(status)) return data;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`generation ${generationId} did not finish`);
}

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quiz-ai-tests-'));
  app = await startServer({
    port: 0, host: '127.0.0.1', dataDir: tempDir, aiMode: 'openai', apiKey: 'unused-local-stub', baseUrl: 'https://maas-api.antdigital.com/v1', model: 'deepseek-v4.1-flash-1214',
    fetchImpl: async (url, options) => {
      lastProviderUrl = String(url);
      providerCalls += 1;
      lastProviderPayload = JSON.parse(options.body);
      if (failNext) { failNext = false; return new Response(JSON.stringify({ error: 'upstream down' }), { status: 503 }); }
      if (holdNext) { holdNext = false; return new Promise((resolve) => options.signal.addEventListener('abort', () => resolve(new Response('{}', { status: 503 })), { once: true })); }
      if (streamNext) { streamNext = false; return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {\"choices\":[{\"delta\":{\"content\":\"流式\"}}]}\n\n')); controller.enqueue(new TextEncoder().encode('data: {\"choices\":[{\"delta\":{\"content\":\"回答\"}}]}\n\n')); controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); controller.close(); } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }); }
      return new Response(JSON.stringify({ choices: [{ message: { content: '服务端生成的辅导回复。' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  origin = app.url;
});
after(async () => {
  if (app) await app.close();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

test('production cookies follow the trusted proxy scheme', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalTrustedProxy = process.env.QUIZ_TRUST_PROXY;
  const secureCookieDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quiz-cookie-tests-'));
  let secureCookieApp;
  process.env.NODE_ENV = 'production';
  process.env.QUIZ_TRUST_PROXY = '1';
  try {
    secureCookieApp = await startServer({ port: 0, host: '127.0.0.1', dataDir: secureCookieDataDir });
    const httpResponse = await fetch(`${secureCookieApp.url}/api/bootstrap`, { headers: { 'X-Forwarded-Proto': 'http' } });
    const httpCookies = typeof httpResponse.headers.getSetCookie === 'function' ? httpResponse.headers.getSetCookie() : [httpResponse.headers.get('set-cookie') || ''];
    assert.equal(httpResponse.status, 200);
    assert.ok(httpCookies.every((cookie) => !/;\s*Secure(?:;|$)/i.test(cookie)));
    const httpsResponse = await fetch(`${secureCookieApp.url}/api/bootstrap`, { headers: { 'X-Forwarded-Proto': 'https' } });
    const httpsCookies = typeof httpsResponse.headers.getSetCookie === 'function' ? httpsResponse.headers.getSetCookie() : [httpsResponse.headers.get('set-cookie') || ''];
    assert.equal(httpsResponse.status, 200);
    assert.ok(httpsCookies.length >= 2);
    assert.ok(httpsCookies.every((cookie) => /;\s*Secure(?:;|$)/i.test(cookie)));
  } finally {
    if (secureCookieApp) await secureCookieApp.close();
    await fs.rm(secureCookieDataDir, { recursive: true, force: true });
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalNodeEnv;
    if (originalTrustedProxy === undefined) delete process.env.QUIZ_TRUST_PROXY; else process.env.QUIZ_TRUST_PROXY = originalTrustedProxy;
  }
});

test('bootstrap issues isolated anonymous HttpOnly cookie and CSRF-protected writes', async () => {
  const a = await bootstrap();
  assert.match(a.response.headers.get('set-cookie'), /quiz_ai_anon=.*HttpOnly.*SameSite=Lax/);
  assert.ok(csrf(a.cookies).length >= 32);
  assert.match(a.data.storageNotice, /清除 Cookie/);
  const denied = await fetch(`${origin}/api/sessions`, { method: 'POST', headers: { Cookie: a.cookies.join('; '), Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': 'session-key-0001' }, body: JSON.stringify({}) });
  assert.equal(denied.status, 403);
  contexts.set('a', a.cookies);
});

test('session creation is idempotent and another browser cannot read it', async () => {
  const a = contexts.get('a');
  const key = 'session-create-0001';
  const first = await request(a, 'POST', '/sessions', { idempotencyKey: key }, { 'Idempotency-Key': key });
  assert.equal(first.status, 201);
  const firstData = await json(first);
  const repeated = await request(a, 'POST', '/sessions', { idempotencyKey: key }, { 'Idempotency-Key': key });
  assert.equal((await json(repeated)).session.id, firstData.session.id);
  assert.equal((await (await request(a, 'GET', '/sessions')).json()).sessions.length, 1);
  const b = await bootstrap(); contexts.set('b', b.cookies);
  assert.equal((await request(b.cookies, 'GET', `/sessions/${firstData.session.id}/messages`)).status, 404);
  assert.equal((await request(b.cookies, 'POST', `/sessions/${firstData.session.id}/activate`, {})).status, 404);
});

test('exam lock rejects AI before provider and server scores only confirmed submission', async () => {
  const a = contexts.get('a');
  const questionId = 'javaweb-第一章-网页开发基础-1';
  const startKey = 'exam-start-000001';
  const started = await request(a, 'POST', '/exams/start', { questionIds: [questionId], idempotencyKey: startKey }, { 'Idempotency-Key': startKey });
  assert.equal(started.status, 201);
  const exam = (await json(started)).exam;
  assert.equal(exam.status, 'in_progress');
  assert.equal(Object.hasOwn(exam.questions[0], 'answer'), false);
  const before = providerCalls;
  const blocked = await request(a, 'POST', '/chat/messages', {
    content: '解释当前题目', context: { questionId, mode: 'exam', examId: exam.id, userAnswer: 'A' }, idempotencyKey: 'blocked-message-0001',
  }, { 'Idempotency-Key': 'blocked-message-0001' });
  assert.equal(blocked.status, 423);
  assert.equal(providerCalls, before, 'provider must not receive any request while exam is active');
  const submitted = await request(a, 'POST', `/exams/${exam.id}/submit`, { answers: [{ id: questionId, answer: 'A' }] });
  assert.equal(submitted.status, 200);
  const result = (await json(submitted)).exam;
  assert.equal(result.status, 'submitted');
  assert.equal(result.result.review[0].correct, true);
  assert.equal((await (await request(a, 'GET', '/bootstrap')).json()).activeExamId, null);
});

test('message snapshots are immutable, requests are idempotent, failures remain retryable', async () => {
  const a = contexts.get('a');
  const questionA = 'javaweb-第一章-网页开发基础-1';
  const questionB = 'javaweb-第一章-网页开发基础-2';
  const firstKey = 'question-a-message-001';
  const firstPayload = { content: '解释这道题', context: { questionId: questionA, mode: 'practice', userAnswer: 'A' }, idempotencyKey: firstKey };
  failNext = true;
  const firstResponse = await request(a, 'POST', '/chat/messages', firstPayload, { 'Idempotency-Key': firstKey });
  assert.equal(firstResponse.status, 202);
  const first = await json(firstResponse);
  const userA = first.userMessage;
  const failed = await waitForGeneration(a, first.assistantMessage.generationId, ['failed']);
  assert.equal(failed.assistantMessage.status, 'failed');
  assert.equal(failed.userMessage.content, '解释这道题');
  assert.equal(failed.userMessage.questionSnapshot.question.id, questionA);

  const retryKey = 'retry-answer-a-0001';
  const retryResponse = await request(a, 'POST', `/messages/${userA.id}/retry`, { idempotencyKey: retryKey }, { 'Idempotency-Key': retryKey });
  assert.equal(retryResponse.status, 202);
  const retried = await json(retryResponse);
  const completed = await waitForGeneration(a, retried.assistantMessage.generationId);
  assert.equal(completed.assistantMessage.content, '服务端生成的辅导回复。');

  const duplicateKey = 'question-b-message-001';
  const secondPayload = { content: '现在看下一题', sessionId: first.sessionId, context: { questionId: questionB, mode: 'practice', userAnswer: '' }, idempotencyKey: duplicateKey };
  const secondResponse = await request(a, 'POST', '/chat/messages', secondPayload, { 'Idempotency-Key': duplicateKey });
  assert.equal(secondResponse.status, 202);
  const second = await json(secondResponse);
  await waitForGeneration(a, second.assistantMessage.generationId);
  const duplicate = await request(a, 'POST', '/chat/messages', secondPayload, { 'Idempotency-Key': duplicateKey });
  assert.equal((await json(duplicate)).userMessage.id, second.userMessage.id);
  const conflict = await request(a, 'POST', '/chat/messages', { ...secondPayload, content: 'different body' }, { 'Idempotency-Key': duplicateKey });
  assert.equal(conflict.status, 409);
  const history = await (await request(a, 'GET', `/sessions/${first.sessionId}/messages?limit=100`)).json();
  const storedA = history.messages.find((message) => message.id === userA.id);
  const storedB = history.messages.find((message) => message.id === second.userMessage.id);
  assert.equal(storedA.questionSnapshot.question.id, questionA);
  assert.equal(storedB.questionSnapshot.question.id, questionB);
});

test('confirmed exam review uses server-owned snapshots and retry never duplicates the user message', async () => {
  const a = contexts.get('a');
  const questionId = 'javaweb-第一章-网页开发基础-1';
  const key = 'exam-review-start-001';
  const start = await request(a, 'POST', '/exams/start', { questionIds: [questionId], idempotencyKey: key }, { 'Idempotency-Key': key });
  const exam = (await json(start)).exam;
  const submit = await request(a, 'POST', `/exams/${exam.id}/submit`, { answers: { [questionId]: 'B' } });
  assert.equal((await json(submit)).exam.status, 'submitted');
  const idempotencyKey = 'exam-review-msg-0001';
  const sent = await request(a, 'POST', '/chat/messages', {
    content: '解释我为什么选错', context: { questionId, mode: 'exam_review', examId: exam.id, userAnswer: 'A' }, idempotencyKey,
  }, { 'Idempotency-Key': idempotencyKey });
  assert.equal(sent.status, 202);
  const data = await json(sent);
  const finished = await waitForGeneration(a, data.assistantMessage.generationId);
  assert.equal(finished.userMessage.questionSnapshot.userAnswer, 'B', 'official submitted answer overrides untrusted client answer');
  assert.equal(lastProviderPayload.messages.some((message) => message.content.includes('\"correctAnswer\":\"A\"')), true);
});

test('streaming provider deltas are forwarded as SSE with a saved final answer', async () => {
  const owner = await bootstrap();
  const key = 'streamed-answer-0001'; streamNext = true;
  const response = await request(owner.cookies, 'POST', '/chat/messages', { content: '请流式解释', context: { mode: 'practice' }, idempotencyKey: key }, { 'Idempotency-Key': key, Accept: 'text/event-stream' });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const body = await response.text();
  assert.match(body, /event: delta/); assert.match(body, /流式/); assert.match(body, /回答/); assert.match(body, /event: done/);
  assert.equal(lastProviderUrl, 'https://maas-api.antdigital.com/v1/chat/completions');
  assert.equal(lastProviderPayload.model, 'deepseek-v4.1-flash-1214');
  assert.equal(lastProviderPayload.stream, true);
  assert.match(lastProviderPayload.messages[0].content, /回答默认简洁/);
  assert.match(lastProviderPayload.messages[0].content, /150 个汉字以内/);
  assert.match(lastProviderPayload.messages[0].content, /用户明确要求详细讲解、推导或完整代码时，再按需要展开/);
  assert.equal(body.includes('unused-local-stub'), false);
});
test('concurrent duplicate sends produce one saved user turn and reject invalid lengths', async () => {
  const owner = await bootstrap();
  const key = 'parallel-send-000001';
  const payload = { content: '同一用户意图', context: { questionId: 'javaweb-第一章-网页开发基础-2', mode: 'practice' }, idempotencyKey: key };
  const beforeCalls = providerCalls;
  const responses = await Promise.all(Array.from({ length: 4 }, () => request(owner.cookies, 'POST', '/chat/messages', payload, { 'Idempotency-Key': key })));
  assert.ok(responses.every((response) => response.status === 200 || response.status === 202));
  const records = await Promise.all(responses.map(json));
  assert.equal(new Set(records.map((item) => item.userMessage.id)).size, 1);
  assert.ok(await waitForGeneration(owner.cookies, records[0].assistantMessage.generationId));
  assert.equal(providerCalls, beforeCalls + 1);
  const empty = await request(owner.cookies, 'POST', '/chat/messages', { content: '  ', idempotencyKey: 'empty-message-0001' }, { 'Idempotency-Key': 'empty-message-0001' });
  assert.equal(empty.status, 400);
  const longKey = 'oversize-message-001';
  const long = await request(owner.cookies, 'POST', '/chat/messages', { content: '字'.repeat(12001), idempotencyKey: longKey }, { 'Idempotency-Key': longKey });
  assert.equal(long.status, 413);
});
test('stop generation cancels only the active response and retains the original question', async () => {
  const a = contexts.get('b');
  const key = 'cancel-message-000001';
  holdNext = true;
  const response = await request(a, 'POST', '/chat/messages', { content: '正在生成时停止', context: { questionId: 'javaweb-第一章-网页开发基础-2', mode: 'practice' }, idempotencyKey: key }, { 'Idempotency-Key': key });
  assert.equal(response.status, 202);
  const sent = await json(response);
  const cancelPath = '/generations/' + encodeURIComponent(sent.assistantMessage.generationId) + '/cancel';
  const cancelled = await request(a, 'POST', cancelPath, {});
  assert.equal(cancelled.status, 200);
  const final = await waitForGeneration(a, sent.assistantMessage.generationId, ['cancelled']);
  assert.equal(final.assistantMessage.status, 'cancelled');
  assert.equal(final.userMessage.content, '正在生成时停止');
  assert.equal(final.userMessage.status, 'cancelled');
});
test('persistent sessions survive server restart with the same anonymous cookie', async () => {
  const a = contexts.get('a');
  const before = await (await request(a, 'GET', '/sessions')).json();
  await app.close();
  app = await startServer({ port: 0, host: '127.0.0.1', dataDir: tempDir, aiMode: 'openai', apiKey: 'unused-local-stub', baseUrl: 'https://maas-api.antdigital.com/v1', model: 'deepseek-v4.1-flash-1214', fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }) });
  origin = app.url;
  const restored = await (await request(a, 'GET', '/sessions')).json();
  assert.deepEqual(restored.sessions.map((item) => item.id).sort(), before.sessions.map((item) => item.id).sort());
});
function cookieHeader(response) { return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '); }
test('first message creates the first session once, then refresh restores it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quiz-ai-first-send-'));
  const service = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, aiMode: 'mock' });
  t.after(async () => { await service.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const boot = await fetch(`${service.url}/api/bootstrap`);
  const cookies = cookieHeader(boot), bootstrap = await boot.json();
  const csrf = bootstrap.csrfToken, key = 'first-message-create-001';
  const send = (text) => fetch(`${service.url}/api/chat/messages`, {
    method: 'POST', headers: { Cookie: cookies, Origin: service.url, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ content: text, context: { mode: 'practice' }, idempotencyKey: key }),
  });
  const first = await send('第一条问题'); assert.equal(first.status, 202); const result = await first.json();
  const duplicate = await send('第一条问题'); assert.equal((await duplicate.json()).userMessage.id, result.userMessage.id);
  const list = await (await fetch(`${service.url}/api/sessions`, { headers: { Cookie: cookies } })).json();
  assert.equal(list.sessions.length, 1); assert.equal(list.activeSessionId, result.sessionId);
  const reopened = await (await fetch(`${service.url}/api/bootstrap`, { headers: { Cookie: cookies } })).json();
  assert.equal(reopened.activeSessionId, result.sessionId); assert.equal(reopened.sessions.length, 1);
});



test('server exam scoring preserves B/S and regex symbols, uses curated synonyms, and excludes subjective questions', async () => {
  const owner = await bootstrap();
  const ids = [
    'javaweb-第二章-Web应用构建和部署基础-11',
    '编译原理客观题-25',
    '编译原理客观题-69',
    '数据库系统复习题-202',
    '第五章理论习题题库-11',
  ];
  const key = 'grading-regression-start-0001';
  const started = await request(owner.cookies, 'POST', '/exams/start', { questionIds: ids, idempotencyKey: key }, { 'Idempotency-Key': key });
  assert.equal(started.status, 201);
  const exam = (await json(started)).exam;
  const submitted = await request(owner.cookies, 'POST', `/exams/${exam.id}/submit`, { answers: {
    [ids[0]]: 'B/S', [ids[1]]: '(a|b)*ab', [ids[2]]: '哈希搜索', [ids[3]]: 'some written answer', [ids[4]]: ['D', 'C', 'A', 'A'],
  } });
  assert.equal(submitted.status, 200);
  const result = (await json(submitted)).exam.result;
  assert.equal(result.review.find((item) => item.questionId === ids[0]).correct, true);
  assert.equal(result.review.find((item) => item.questionId === ids[1]).correct, true);
  assert.equal(result.review.find((item) => item.questionId === ids[2]).correct, true);
  const subjective = result.review.find((item) => item.questionId === ids[3]);
  assert.equal(subjective.gradable, false);
  assert.equal(subjective.correct, null);
  assert.equal(result.review.find((item) => item.questionId === ids[4]).correct, true);
  assert.equal(result.gradableCount, 4);
  assert.equal(result.correctCount, 4);
  const wrongKey = 'grading-regression-start-0002';
  const wrongStart = await request(owner.cookies, 'POST', '/exams/start', { questionIds: [ids[0]], idempotencyKey: wrongKey }, { 'Idempotency-Key': wrongKey });
  const wrongExam = (await json(wrongStart)).exam;
  const wrongSubmit = await request(owner.cookies, 'POST', `/exams/${wrongExam.id}/submit`, { answers: { [ids[0]]: 'B' } });
  assert.equal((await json(wrongSubmit)).exam.result.correctCount, 0);
});

test('an active exam can be explicitly ended and a new paper can then start', async () => {
  const owner = await bootstrap();
  const key = 'exam-end-start-0001';
  const started = await request(owner.cookies, 'POST', '/exams/start', { questionIds: ['javaweb-第一章-网页开发基础-1'], idempotencyKey: key }, { 'Idempotency-Key': key });
  const exam = (await json(started)).exam;
  const endedResponse = await request(owner.cookies, 'POST', `/exams/${exam.id}/end`, {});
  assert.equal(endedResponse.status, 200);
  assert.equal((await json(endedResponse)).exam.status, 'abandoned');
  const boot = await request(owner.cookies, 'GET', '/bootstrap');
  assert.equal((await json(boot)).activeExamId, null);
  const nextKey = 'exam-end-start-0002';
  const next = await request(owner.cookies, 'POST', '/exams/start', { questionIds: ['javaweb-第一章-网页开发基础-2'], idempotencyKey: nextKey }, { 'Idempotency-Key': nextKey });
  assert.equal(next.status, 201);
});


test('legacy SQLite exam schema migrates in place to support explicit ending', async () => {
  const legacyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quiz-legacy-exam-'));
  const dbPath = path.join(legacyDir, 'ai-assistant.sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE visitors (id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL UNIQUE, active_session_id TEXT, active_exam_id TEXT, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
    CREATE TABLE exam_attempts (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, public_id TEXT NOT NULL UNIQUE, visitor_id TEXT NOT NULL REFERENCES visitors(id),
      status TEXT NOT NULL CHECK(status IN ('in_progress','submitted')), idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL,
      questions_json TEXT NOT NULL, answers_json TEXT NOT NULL DEFAULT '{}', result_json TEXT, created_at TEXT NOT NULL, submitted_at TEXT,
      UNIQUE(visitor_id,idempotency_key)
    );
    CREATE UNIQUE INDEX idx_one_active_exam_per_visitor ON exam_attempts(visitor_id) WHERE status='in_progress';
  `);
  legacy.close();
  let service;
  try {
    service = await startServer({ port: 0, host: '127.0.0.1', dataDir: legacyDir, aiMode: 'mock' });
    const migrated = new DatabaseSync(dbPath);
    const columns = migrated.prepare('PRAGMA table_info(exam_attempts)').all().map((row) => row.name);
    const indexSql = migrated.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_one_active_exam_per_visitor'").get()?.sql || '';
    assert.ok(columns.includes('ended_at'));
    assert.match(indexSql, /ended_at IS NULL/);
    migrated.close();
  } finally {
    if (service) await service.close();
    await fs.rm(legacyDir, { recursive: true, force: true });
  }
});
