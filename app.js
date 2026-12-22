import { isAnswerCorrect as gradeAnswer, normalizeChoiceAnswer, isAutomaticallyGradable, isSubjectiveQuestion, mapDisplayedChoiceAnswer } from "./data/grading-rules.mjs";
const storeKey = "networkQuizSystem.v3";

const state = {
  banks: [],
  selectedBankIds: new Set(),
  filter: "all",
  recordView: "all",
  mode: "practice",
  index: 0,
  selected: new Set(),
  submitted: false,
  examFinished: false,
  examResult: null,
  examAnswers: {},
  examQuestionIds: null,
  shuffledIds: null,
  optionsShuffled: false,
  optionShuffleMaps: {},
  keepVisibleId: null,
  keepVisibleIds: new Set(),
  sessionCard: {},
  collapsedGroups: new Set(),
  progress: loadProgress(),
  examServer: { status: "notExam", examId: null, result: null, error: "" },
  examReviewMode: false,
  unsubmittedExamId: null,
  quizBootstrapPromise: null,
  examSaveTimer: null,
  examSavePromise: Promise.resolve(),
  recoverableExam: null,
  practiceImmediateSingle: true,
  search: "",
  typeFilter: "all",
  onlyUnanswered: false,
  deleteUndo: null,
  mobileCardOpen: false,
  examScopeBankIds: [],
};

function createRequestId() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  let filled = false;
  try { if (typeof cryptoApi?.getRandomValues === "function") { cryptoApi.getRandomValues(bytes); filled = true; } } catch { /* Fall back to collision-resistant-enough idempotency entropy below. */ }
  if (!filled) for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function loadProgress() {
  const empty = { schemaVersion: 4, wrong: {}, favorites: {}, attempts: {}, drafts: {}, selfAssessments: {}, preferences: { singleImmediate: true }, location: null, examDraft: null };
  try {
    const parsed = JSON.parse(localStorage.getItem(storeKey) || "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
    const progress = { ...empty, ...parsed };
    for (const key of ["wrong", "favorites", "attempts", "drafts", "selfAssessments"]) {
      if (!progress[key] || typeof progress[key] !== "object" || Array.isArray(progress[key])) progress[key] = {};
    }
    progress.preferences = { ...empty.preferences, ...(progress.preferences && typeof progress.preferences === "object" ? progress.preferences : {}) };
    progress.schemaVersion = 4;
    return progress;
  } catch {
    return empty;
  }
}

function announceStatus(message, kind = "info") {
  const status = document.querySelector("#appStatus");
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = kind;
}

function saveProgress(message = "") {
  try {
    localStorage.setItem(storeKey, JSON.stringify(state.progress));
    if (message) announceStatus(message, "success");
    return true;
  } catch {
    announceStatus("浏览器未能保存本机学习记录；请检查存储空间或浏览器权限。", "error");
    return false;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function answerLabels(question) {
  return normalizeChoiceAnswer(question.answer, question).split("").filter(Boolean);
}

function isAnswerCorrect(question, userAnswer) {
  if (question.options?.length) {
    const original = mapDisplayedChoiceAnswer(userAnswer, displayedOptions(question));
    return gradeAnswer(question, original) === true;
  }
  return gradeAnswer(question, userAnswer) === true;
}

function optionLabels(question) {
  return question.options.map((option) => option.label);
}

function optionMapFor(question) {
  const labels = optionLabels(question);
  const mapped = state.optionShuffleMaps[question.id];
  if (!state.optionsShuffled || !mapped || mapped.length !== labels.length) return labels;
  return mapped;
}

function currentOriginalChoiceAnswer(question) {
  return [...state.selected].map((label) => displayedOptions(question).find((option) => option.label === label)?.originalLabel || label).sort().join("");
}

function persistCurrentDraft(question = currentQuestion()) {
  if (!question || state.mode === "exam" || state.mode === "memorize") return;
  state.progress.drafts[question.id] = {
    answer: currentOriginalChoiceAnswer(question),
    text: question.options.length ? "" : document.querySelector("#fillAnswer").value,
    submitted: Boolean(state.submitted),
    revealed: Boolean(state.submitted),
    updatedAt: Date.now(),
  };
  state.progress.location = {
    bankIds: [...state.selectedBankIds], filter: state.filter, mode: state.mode,
    questionId: question.id, search: state.search, typeFilter: state.typeFilter, onlyUnanswered: state.onlyUnanswered,
    shuffledIds: state.shuffledIds, optionsShuffled: state.optionsShuffled, optionShuffleMaps: state.optionShuffleMaps,
  };
  saveProgress();
}

function persistPracticeLocation(question = currentQuestion()) {
  if (!question || state.mode === "exam") return;
  state.progress.location = { bankIds: [...state.selectedBankIds], filter: state.filter, mode: state.mode, questionId: question.id,
    search: state.search, typeFilter: state.typeFilter, onlyUnanswered: state.onlyUnanswered,
    shuffledIds: state.shuffledIds, optionsShuffled: state.optionsShuffled, optionShuffleMaps: state.optionShuffleMaps };
  saveProgress();
}

function restoreCurrentDraft(question) {
  if (!question || state.mode === "exam" || state.mode === "memorize") return;
  const draft = state.progress.drafts?.[question.id];
  if (!draft) { state.selected = new Set(); state.submitted = false; document.querySelector("#fillAnswer").value = ""; return; }
  const original = new Set(String(draft.answer || "").split(""));
  state.selected = new Set(displayedOptions(question).filter((option) => original.has(option.originalLabel)).map((option) => option.label));
  state.submitted = Boolean(draft.submitted);
  document.querySelector("#fillAnswer").value = String(draft.text || "");
}

function displayedOptions(question) {
  const labels = optionLabels(question);
  const byOriginalLabel = new Map(question.options.map((option) => [option.label, option]));
  const map = optionMapFor(question);
  return labels.map((displayLabel, index) => {
    const original = byOriginalLabel.get(map[index]) || question.options[index];
    return {
      label: displayLabel,
      originalLabel: original.label,
      text: original.text,
      images: original.images || [],
    };
  });
}

function mediaList(items) {
  return Array.isArray(items) ? items.filter(Boolean) : [];
}

function renderImages(container, images, className = "question-images") {
  const list = mediaList(images);
  if (!list.length) return;
  const wrap = document.createElement("div");
  wrap.className = className;
  list.forEach((src, index) => {
    const img = document.createElement("img");
    img.src = src;
    img.alt = `题图 ${index + 1}`;
    img.loading = "lazy";
    wrap.appendChild(img);
  });
  container.appendChild(wrap);
}

function renderImageAttachments(container, images) {
  const list = mediaList(images);
  if (!list.length) return;
  const details = document.createElement("details");
  details.className = "image-attachments";
  details.innerHTML = `<summary>查看原题图片（${list.length} 张）</summary>`;
  renderImages(details, list);
  container.appendChild(details);
}

function bankGroupName(bank) {
  if (/JavaWeb/i.test(bank.title || "") || /javaweb/i.test(bank.fileName || "")) return "JavaWeb";
  if (/植物生理学/.test(bank.title) || /植物生理学/.test(bank.fileName || "")) return "植物生理学";
  if (/编译原理/.test(bank.title) || /编译原理/.test(bank.fileName || "")) return "编译原理";
  if (/数据库/.test(bank.title) || /数据库/.test(bank.fileName || "")) return "数据库系统";
  if (/计算机网络/.test(bank.title) || /计算机网络/.test(bank.fileName || "")) return "计算机网络";
  return "其他题库";
}

function displayedAnswerLabels(question) {
  if (!question.options.length) return answerLabels(question);
  const originals = new Set(answerLabels(question));
  return displayedOptions(question)
    .filter((option) => originals.has(option.originalLabel))
    .map((option) => option.label);
}

function isMulti(question) {
  return /多选/.test(question.type || "") || displayedAnswerLabels(question).length > 1;
}

function allQuestions() {
  return state.banks.flatMap((bank) =>
    bank.questions.map((question) => ({ ...question, bankId: bank.id, bankTitle: bank.title }))
  );
}

function normalizeQuestionType(type = "") {
  const value = String(type).toLocaleLowerCase();
  if (/单选/.test(value)) return "单选题";
  if (/多选/.test(value)) return "多选题";
  if (/判断/.test(value)) return "判断题";
  if (/填空/.test(value)) return "填空题";
  if (/sql/.test(value)) return "SQL题";
  if (/简答/.test(value)) return "简答题";
  if (/分析/.test(value)) return "分析题";
  if (/设计/.test(value)) return "设计题";
  if (/论述|综合/.test(value)) return "论述题";
  if (/连线/.test(value)) return "连线题";
  return String(type || "未分类");
}

function currentQuestions() {
  let questions = allQuestions();
  if (state.mode === "exam" && Array.isArray(state.examQuestionIds)) {
    const byId = new Map(questions.map((question) => [question.id, question]));
    return state.examQuestionIds.map((id) => byId.get(id)).filter(Boolean);
  }
  if (state.filter === "all") questions = state.selectedBankIds.size ? questions.filter((question) => state.selectedBankIds.has(question.bankId)) : [];
  if (state.filter === "wrong") {
    if (state.selectedBankIds.size) questions = questions.filter((question) => state.selectedBankIds.has(question.bankId));
    questions = questions.filter((question) => state.progress.wrong[question.id] || state.keepVisibleIds.has(question.id));
  }
  if (state.filter === "favorite") {
    if (state.selectedBankIds.size) questions = questions.filter((question) => state.selectedBankIds.has(question.bankId));
    questions = questions.filter((question) => state.progress.favorites[question.id] || state.keepVisibleIds.has(question.id));
  }
  if (state.search.trim()) {
    const term = state.search.trim().toLocaleLowerCase();
    questions = questions.filter((question) => `${question.stem || ""} ${question.bankTitle || ""} ${question.number || ""}`.toLocaleLowerCase().includes(term));
  }
  if (state.typeFilter !== "all") questions = questions.filter((question) => normalizeQuestionType(question.type) === state.typeFilter);
  if (state.onlyUnanswered) questions = questions.filter((question) => !state.progress.drafts?.[question.id]?.submitted);
  if (state.shuffledIds) {
    const byId = new Map(questions.map((question) => [question.id, question]));
    const ordered = state.shuffledIds.map((id) => byId.get(id)).filter(Boolean);
    const remaining = questions.filter((question) => !state.shuffledIds.includes(question.id));
    questions = [...ordered, ...remaining];
  }
  return questions;
}

function currentQuestion() {
  return currentQuestions()[state.index];
}

function isObjectiveQuestion(question) {
  return question && question.options && question.options.length > 0;
}

function isMajorQuestion(question) {
  return question && isSubjectiveQuestion(question);
}

function shouldUseListView(question) {
  return state.mode !== "exam" && isMajorQuestion(question);
}

function needsWrittenAnswer(question) {
  return question && !isObjectiveQuestion(question);
}

function currentListQuestions(questions) {
  if (!questions.length) return [];
  const start = state.index;
  const currentType = questions[start]?.type || "";
  if (!isMajorQuestion(questions[start])) return [];
  return questions.slice(start).filter((question) => isMajorQuestion(question) && question.type === currentType);
}

function resetRun(keepExam = false) {
  state.index = 0;
  state.selected = new Set();
  state.submitted = false;
  state.shuffledIds = null;
  state.optionsShuffled = false;
  state.optionShuffleMaps = {};
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  state.sessionCard = {};
  if (!keepExam) {
    state.examFinished = false;
    state.examResult = null;
    state.examAnswers = {};
    state.examQuestionIds = null;
  }
  document.querySelector("#fillAnswer").value = "";
}

function resetPosition(keepExam = false) {
  state.index = 0;
  state.selected = new Set();
  state.submitted = false;
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  if (!keepExam) {
    state.examFinished = false;
    state.examResult = null;
    state.examAnswers = {};
    state.examQuestionIds = null;
  }
  document.querySelector("#fillAnswer").value = "";
}

function quizApiCsrfToken() {
  const match = document.cookie.match(/(?:^|;\s*)quiz_ai_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function quizEnsureBootstrap() {
  if (!state.quizBootstrapPromise) state.quizBootstrapPromise = fetch("/api/bootstrap", { credentials: "same-origin", cache: "no-store" }).then(async (response) => { const value = await response.json().catch(() => ({})); if (!response.ok) throw new Error(value.error?.message || "无法确认匿名访客状态。"); return value; }).catch((error) => { state.quizBootstrapPromise = null; throw error; });
  return state.quizBootstrapPromise;
}

async function quizApiPost(path, body, idempotencyKey = "") {
  const response = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-CSRF-Token": quizApiCsrfToken(), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) }, body: JSON.stringify(idempotencyKey ? { ...body, idempotencyKey } : body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || ("请求失败 (" + response.status + ")"));
  return payload;
}

function publishQuizContext(question = currentQuestion()) {
  const answer = question ? getUserAnswer(question) : "";
  const examActive = ["pending", "inProgress", "unknown"].includes(state.examServer.status);
  const examConfirmed = state.examServer.status === "confirmed";
  const isExam = (state.mode === "exam" && (examActive || examConfirmed)) || state.examReviewMode;
  const contextMode = state.mode === "exam" && examConfirmed ? "examReview" : state.mode === "exam" && !examActive ? "practice" : state.mode;
  let review = null;
  if (isExam && state.examServer.status === "confirmed" && state.examServer.result) review = state.examServer.result.review?.find((item) => (item.id || item.questionId) === question?.id) || null;
  const context = question ? { id: question.id, bankId: question.bankId, bankTitle: question.bankTitle, number: question.number, type: question.type, stem: question.stem, options: displayedOptions(question).map(({ label, text }) => ({ label, text })), userAnswer: isExam && review ? review.userAnswer : answer, mode: state.examReviewMode ? "examReview" : contextMode, exam: isExam ? { status: state.examServer.status, examId: state.examServer.examId, submitted: state.examServer.status === "confirmed", review: review ? { userAnswer: review.userAnswer, correctAnswer: review.correctAnswer, correct: review.correct, explanation: question.explanation || "" } : null } : null } : null;
  window.quizCurrentQuestion = context ? structuredClone(context) : null;
  window.dispatchEvent(new CustomEvent("quiz:context-change", { detail: window.quizCurrentQuestion }));
}

function publishExamServerState() {
  const active = Boolean(state.unsubmittedExamId || (state.recoverableExam && state.recoverableExam.status === "in_progress"));
  window.dispatchEvent(new CustomEvent("quiz:exam-state", { detail: { ...state.examServer, confirmed: state.examServer.status === "confirmed", active } }));
  publishQuizContext();
}

async function startServerExam(questionIds) {
  state.examServer = { status: "pending", examId: null, result: null, error: "" };
  publishExamServerState();
  render();
  try {
    const startKey = createRequestId();
    const result = await quizApiPost("/api/exams/start", { questionIds }, startKey);
    const exam = result.exam || result;
    state.unsubmittedExamId = exam.id || exam.examId;
    state.examQuestionIds = (exam.questions || []).map((question) => question.id);
    if (!state.examQuestionIds.length) throw new Error("服务端返回的试卷为空，请检查考试范围后重试。");
    const found = allQuestions().filter((question) => state.examQuestionIds.includes(question.id));
    if (!state.examScopeBankIds.length) state.examScopeBankIds = [...new Set(found.map((question) => question.bankId))];
    state.selectedBankIds = new Set(found.map((question) => question.bankId));
    state.filter = "all";
    state.recordView = "all";
    state.examAnswers = {};
    state.index = 0;
    state.examServer = { status: "inProgress", examId: state.unsubmittedExamId, result: null, error: "" };
    saveExamDraft();
  } catch (error) {
    // A failed request may have reached the server, so keep the exam lock until bootstrap verifies its state.
    state.examServer = { status: "unknown", examId: null, result: null, error: error.message };
  }
  publishExamServerState();
  render();
}

async function prepareExamMode() {
  state.mode = "exam";
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === "exam"));
  state.examReviewMode = false;
  state.examServer = { status: "config", examId: null, result: null, error: "" };
  state.recoverableExam = null;
  resetPosition();
  render();
  try {
    state.quizBootstrapPromise = null;
    const bootstrap = await quizEnsureBootstrap();
    const serverExamId = bootstrap.activeExamId || state.progress.examDraft?.examId;
    if (!serverExamId) {
      state.unsubmittedExamId = null; state.recoverableExam = null; state.examQuestionIds = null;
      publishExamServerState(); render(); return;
    }
    const response = await fetch("/api/exams/" + encodeURIComponent(serverExamId), { credentials: "same-origin", cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.exam) throw new Error("无法恢复服务端中的考试。");
    if (payload.exam.status === "submitted") {
      restoreSubmittedExam(payload.exam);
      render();
      return;
    }
    if (payload.exam.status !== "in_progress") {
      state.unsubmittedExamId = null; state.recoverableExam = null; state.examQuestionIds = null;
      state.progress.examDraft = null; saveProgress(); publishExamServerState(); render(); return;
    }
    state.recoverableExam = payload.exam;
    state.examServer = { status: "resumeAvailable", examId: payload.exam.id, result: null, error: "" };
  } catch (error) {
    state.examServer = { ...state.examServer, status: "unknown", error: `暂时无法检查未完成考试：${error.message}` };
  }
  publishExamServerState();
  render();
}

function restoreSubmittedExam(exam) {
  const local = state.progress.examDraft?.examId === exam.id ? state.progress.examDraft : null;
  state.examQuestionIds = (exam.questions || []).map((question) => question.id);
  const found = allQuestions().filter((question) => state.examQuestionIds.includes(question.id));
  state.examScopeBankIds = Array.isArray(local?.bankIds) ? local.bankIds : [...new Set(found.map((question) => question.bankId))];
  state.selectedBankIds = new Set(found.map((question) => question.bankId));
  state.filter = "all";
  state.optionShuffleMaps = local?.optionShuffleMaps || {};
  state.optionsShuffled = Boolean(local?.optionsShuffled);
  state.examAnswers = {};
  for (const question of found) {
    const original = String(exam.result?.answers?.[question.id] || "");
    state.examAnswers[question.id] = question.options.length
      ? displayedOptions(question).filter((option) => original.includes(option.originalLabel)).map((option) => option.label).sort().join("")
      : original;
  }
  state.index = Math.max(0, Math.min(Number(local?.index || 0), Math.max(0, found.length - 1)));
  state.examFinished = true;
  state.examResult = { checkedCount: exam.result?.gradableCount || 0, correctCount: exam.result?.correctCount || 0,
    review: (exam.result?.review || []).map((item) => ({ id: item.questionId, userAnswer: item.userAnswer, correct: item.correct === true, gradable: item.gradable === true, correctAnswer: item.correctAnswer || "" })) };
  state.examServer = { status: "confirmed", examId: exam.id, result: exam.result, error: "" };
  state.unsubmittedExamId = null;
  publishExamServerState();
}

async function resumeServerExam() {
  const exam = state.recoverableExam;
  if (!exam?.id) return;
  const local = state.progress.examDraft?.examId === exam.id ? state.progress.examDraft : null;
  state.examQuestionIds = (exam.questions || []).map((question) => question.id);
  const found = allQuestions().filter((question) => state.examQuestionIds.includes(question.id));
  if (found.length !== state.examQuestionIds.length) {
    state.examServer.error = "本地题库版本与服务端考试题目不一致，无法安全恢复。";
    render(); return;
  }
  state.examScopeBankIds = Array.isArray(local?.bankIds) ? local.bankIds : [...new Set(found.map((question) => question.bankId))];
  state.selectedBankIds = new Set(found.map((question) => question.bankId));
  state.filter = "all";
  state.recordView = "all";
  state.optionShuffleMaps = local?.optionShuffleMaps || {};
  state.optionsShuffled = Boolean(local?.optionsShuffled);
  state.index = Math.max(0, Math.min(Number(local?.index || 0), state.examQuestionIds.length - 1));
  state.unsubmittedExamId = exam.id;
  state.examAnswers = {};
  for (const question of found) {
    const original = String(exam.answers?.[question.id] || "");
    if (!question.options.length) state.examAnswers[question.id] = original;
    else state.examAnswers[question.id] = displayedOptions(question).filter((option) => original.includes(option.originalLabel)).map((option) => option.label).sort().join("");
  }
  state.examFinished = false;
  state.examResult = null;
  state.examServer = { status: "inProgress", examId: exam.id, result: null, error: "" };
  restoreExamQuestionInput();
  saveExamDraft();
  publishExamServerState();
  render();
}

function restoreExamQuestionInput() {
  const question = currentQuestion();
  const answer = question ? String(state.examAnswers[question.id] || "") : "";
  state.selected = new Set(question?.options?.length ? answer.split("") : []);
  document.querySelector("#fillAnswer").value = question && !question.options.length ? answer : "";
}

function saveExamDraft() {
  state.progress.examDraft = {
    examId: state.examServer.examId || state.unsubmittedExamId || null,
    questionIds: state.examQuestionIds || [], answers: { ...state.examAnswers }, index: state.index,
    optionShuffleMaps: state.optionShuffleMaps, optionsShuffled: state.optionsShuffled,
    bankIds: state.examScopeBankIds.length ? state.examScopeBankIds : [...state.selectedBankIds],
    updatedAt: Date.now(),
  };
  saveProgress();
}

async function endServerExam() {
  const examId = state.examServer.examId || state.recoverableExam?.id;
  if (!examId || !confirm("结束这场未交卷考试？未同步的答案可能无法恢复；结束后将解除 AI 考试锁定。")) return;
  state.examServer = { ...state.examServer, status: "pending", error: "" };
  render();
  try {
    await quizApiPost(`/api/exams/${encodeURIComponent(examId)}/end`, {}, createRequestId());
    state.unsubmittedExamId = null;
    state.recoverableExam = null;
    state.progress.examDraft = null;
    state.examQuestionIds = null;
    state.examAnswers = {};
    state.quizBootstrapPromise = null;
    state.examServer = { status: "ended", examId, result: null, error: "本场考试已结束，可以重新配置。" };
  } catch (error) {
    state.examServer = { ...state.examServer, status: "resumeAvailable", error: `结束考试失败：${error.message}` };
  }
  saveProgress();
  publishExamServerState();
  render();
}

async function persistExamAnswersNow() {
  const examId = state.examServer.examId;
  if (!examId || !["inProgress", "unknown"].includes(state.examServer.status)) return;
  const answers = {};
  for (const question of currentQuestions()) {
    const displayed = String(state.examAnswers[question.id] || "");
    answers[question.id] = question.options.length
      ? [...displayed].map((label) => displayedOptions(question).find((option) => option.label === label)?.originalLabel || label).join("")
      : displayed;
  }
  const save = async () => {
    const response = await fetch("/api/exams/" + encodeURIComponent(examId) + "/answers", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-CSRF-Token": quizApiCsrfToken() }, body: JSON.stringify({ answers }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "考试作答暂未同步到服务端。");
  };
  state.examSavePromise = state.examSavePromise.catch(() => {}).then(save);
  try {
    await state.examSavePromise;
    state.examServer.error = "";
    announceStatus("考试作答已保存", "success");
  } catch (error) {
    state.examServer.error = error.message;
    announceStatus(`保存失败：${error.message}`, "error");
    publishExamServerState();
  }
}

function scheduleExamAnswersSave() {
  if (state.examSaveTimer) clearTimeout(state.examSaveTimer);
  state.examSaveTimer = setTimeout(() => { state.examSavePromise = persistExamAnswersNow(); }, 250);
}

async function submitServerExam(answers) {
  const examId = state.examServer.examId;
  if (state.examSaveTimer) { clearTimeout(state.examSaveTimer); state.examSaveTimer = null; state.examSavePromise = persistExamAnswersNow(); }
  await state.examSavePromise;
  state.examServer = { ...state.examServer, status: "pending", error: "" };
  publishExamServerState();
  try {
    if (!examId) throw new Error("考试状态尚未确认，请重新开始考试后再交卷。");
    const response = await quizApiPost("/api/exams/" + encodeURIComponent(examId) + "/submit", { answers }, createRequestId());
    const exam = response.exam || response;
    if (exam.status !== "submitted" || !exam.result) throw new Error("服务端尚未确认交卷。");
    const review = (exam.result.review || []).map((item) => ({ id: item.questionId, userAnswer: item.userAnswer, correct: item.correct === true, gradable: item.gradable === true, correctAnswer: item.correctAnswer || "" }));
    state.examFinished = true;
    state.examResult = { checkedCount: exam.result.gradableCount || 0, correctCount: exam.result.correctCount || 0, review };
    for (const item of (exam.result.review || [])) { if (!item.gradable) continue; if (item.correct) delete state.progress.wrong[item.questionId]; else state.progress.wrong[item.questionId] = { at: Date.now(), answer: item.userAnswer || "" }; }
    saveProgress();
    state.examServer = { status: "confirmed", examId: exam.id || examId, result: exam.result, error: "" };
    state.unsubmittedExamId = null;
    state.quizBootstrapPromise = null;
    state.progress.examDraft = { examId: exam.id || examId, questionIds: state.examQuestionIds || [], answers: { ...state.examAnswers }, index: state.index, submittedResult: exam.result, optionShuffleMaps: state.optionShuffleMaps, optionsShuffled: state.optionsShuffled, bankIds: state.examScopeBankIds, updatedAt: Date.now() };
  } catch (error) { state.examServer = { ...state.examServer, status: "unknown", result: null, error: error.message }; }
  publishExamServerState();
  render();
}

function setMode(mode) {
  if (mode === "exam") { prepareExamMode(); return; }
  state.examReviewMode = false;
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  persistCurrentDraft();
  state.mode = mode;
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === mode));
  resetPosition();
  const activeExamId = state.unsubmittedExamId || (state.recoverableExam?.status === "in_progress" ? state.recoverableExam.id : null);
  state.examServer = activeExamId
    ? { status: "inProgress", examId: activeExamId, result: null, error: "考试仍在进行；点击考试可恢复继续。" }
    : ["pending", "unknown"].includes(state.examServer.status)
      ? { ...state.examServer, status: "unknown", error: state.examServer.error || "考试状态尚未确认；点击考试检查服务器状态。" }
      : { status: "notExam", examId: null, result: null, error: "" };
  publishExamServerState();
  render();
  persistPracticeLocation(currentQuestion());
}

function requestedExamSize() {
  const raw = document.querySelector("#examSizeInput").value.trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) throw new Error("题数请输入正整数，留空表示全部题目。");
  const value = Number(raw);
  if (value < 1) throw new Error("自定义题数至少为 1；留空可选择全部题目。");
  return value;
}

function baseExamQuestions() {
  const saved = state.examQuestionIds;
  state.examQuestionIds = null;
  const questions = state.selectedBankIds.size || state.filter !== "all" ? currentQuestions() : allQuestions();
  state.examQuestionIds = saved;
  return questions;
}

function applyExamQuestionLimit() {
  const questions = baseExamQuestions();
  const size = requestedExamSize();
  if (!questions.length) throw new Error("当前课程和筛选范围没有可参加考试的题目。");
  if (size != null && size > questions.length) throw new Error(`题数不能超过当前范围的 ${questions.length} 道题。`);
  if (size != null && size > 200) throw new Error("单场考试最多 200 道题。");
  const limited = size == null ? questions : shuffleArray(questions).slice(0, size);
  return limited.map((question) => question.id);
}

function startConfiguredExam() {
  if (state.examServer.status === "pending") return;
  let questionIds;
  try { questionIds = applyExamQuestionLimit(); }
  catch (error) { state.examServer.error = error.message; render(); announceStatus(error.message, "error"); return; }
  state.examScopeBankIds = [...state.selectedBankIds];
  state.examQuestionIds = questionIds;
  state.index = 0;
  state.selected = new Set();
  state.submitted = false;
  state.examFinished = false;
  state.examResult = null;
  state.examAnswers = {};
  document.querySelector("#fillAnswer").value = "";
  startServerExam(questionIds);
}

function renderExamSetup(questions) {
  const panel = document.querySelector("#examSetup");
  if (state.mode === "exam") questions = baseExamQuestions();
  const active = state.examServer.status === "resumeAvailable" && state.recoverableExam;
  panel.classList.toggle("hidden", state.mode !== "exam" || !["config", "resumeAvailable", "pending", "ended"].includes(state.examServer.status));
  document.querySelector(".question-shell").classList.toggle("hidden", state.mode === "exam" && !panel.classList.contains("hidden"));
  if (state.mode !== "exam" || panel.classList.contains("hidden")) return;
  const typeCounts = new Map();
  questions.forEach((question) => typeCounts.set(question.type || "未分类", (typeCounts.get(question.type || "未分类") || 0) + 1));
  const summary = [...typeCounts].map(([type, count]) => `${escapeHtml(type)} ${count}`).join(" · ") || "无题目";
  document.querySelector("#progressText").textContent = `0 / ${questions.length}`;
  panel.innerHTML = `<p class="meta">考试准备</p><h2 id="examSetupTitle">先配置试卷，再开始作答</h2>
    <p>范围：${state.selectedBankIds.size ? `${state.selectedBankIds.size} 个已选题库` : "全部题库"} · 可用 ${questions.length} 题</p>
    <p class="exam-type-summary">题型：${summary}</p>
    ${state.examServer.error ? `<p class="exam-error" role="alert">${escapeHtml(state.examServer.error)}</p>` : ""}
    ${active ? `<div class="exam-recovery"><strong>发现一场未完成考试</strong><p>${active.questions.length} 题 · 已作答 ${Object.keys(active.answers || {}).length} 题</p><div><button id="resumeExamBtn" type="button">继续这场考试</button><button id="endExamBtn" class="ghost danger" type="button">结束这场考试</button></div></div>` : `<p>题数留空表示全部题目；自定义数量会从当前范围随机抽题（最多 200 题）。请在顶部输入题数并点击“开始考试”。</p>`}
    ${state.examServer.status === "pending" ? `<p role="status">正在与服务端确认试卷…</p>` : ""}`;
  panel.querySelector("#resumeExamBtn")?.addEventListener("click", resumeServerExam);
  panel.querySelector("#endExamBtn")?.addEventListener("click", endServerExam);
  const start = document.querySelector("#applyExamSizeBtn");
  if (start) { start.textContent = "开始考试"; start.disabled = state.examServer.status === "pending" || Boolean(active); }
}

function render() {
  document.querySelectorAll(".tab[data-mode]").forEach((tab) => {
    const selected = tab.dataset.mode === state.mode;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  renderBanks();
  renderRecords();
  renderExamResult();

  ensureListView();
  const questions = currentQuestions();
  renderExamSetup(questions);
  if (state.index >= questions.length) state.index = Math.max(0, questions.length - 1);
  const question = questions[state.index];
  const listMode = shouldUseListView(question);
  document.querySelectorAll(".stem-media").forEach((item) => item.remove());

  document.querySelector("#progressText").textContent = `${questions.length ? state.index + 1 : 0} / ${questions.length}`;
  const scopeIds = new Set(allQuestions().filter((question) => !state.selectedBankIds.size || state.selectedBankIds.has(question.bankId)).map((question) => question.id));
  const scopedWrongCount = Object.keys(state.progress.wrong).filter((id) => scopeIds.has(id)).length;
  const scopedFavoriteCount = Object.keys(state.progress.favorites).filter((id) => scopeIds.has(id)).length;
  const filterSummary = document.querySelector("#filterSummary");
  if (filterSummary) filterSummary.textContent = `${questions.length} 道匹配题目${state.search || state.filter !== "all" || state.typeFilter !== "all" || state.onlyUnanswered ? "（已应用筛选）" : ""}`;
  document.querySelector("#scoreText").textContent = `错题 ${scopedWrongCount} · 收藏 ${scopedFavoriteCount}`;
  document.querySelector("#shuffleBtn").disabled = questions.length < 2;
  document.querySelector("#shuffleBtn").textContent = state.shuffledIds ? "恢复原顺序" : "随机题序";
  document.querySelector("#shuffleBtn").title = state.shuffledIds ? "恢复题库原始顺序" : "随机排列当前题目";
  document.querySelector("#shuffleOptionsBtn").disabled = state.mode === "exam" || !questions.some((item) => item.options.length > 1);
  document.querySelector("#shuffleOptionsBtn").textContent = state.optionsShuffled ? "选项已随机" : "随机选项内容";
  document.querySelector("#wrongCount").textContent = scopedWrongCount;
  document.querySelector("#favoriteCount").textContent = scopedFavoriteCount;
  document.querySelector(".exam-size-control").classList.toggle("hidden", state.mode !== "exam");
  document.querySelectorAll(".quick-card").forEach((button) => button.classList.toggle("active", button.dataset.filter === state.recordView));
  document.querySelectorAll(".scope-card, .quick-card").forEach((button) => button.classList.toggle("scope-active", button.dataset.filter === state.filter));
  document.querySelector("#listView").classList.toggle("hidden", !listMode);

  if (!question) {
    document.querySelector(".actions").classList.remove("hidden");
    const hasSelectedBank = state.selectedBankIds.size > 0;
    document.querySelector("#questionMeta").textContent = hasSelectedBank ? "暂无题目" : "请选择题库";
    document.querySelector("#questionStem").textContent = hasSelectedBank ? "当前范围下没有题目。" : "请先在左侧选择一个或多个题库开始练习。";
    document.querySelector("#options").innerHTML = "";
    document.querySelector("#questionNotice").classList.add("hidden");
    document.querySelector("#listView").innerHTML = "";
    document.querySelector("#feedback").classList.add("hidden");
    document.querySelector("#fillWrap").classList.add("hidden");
    document.querySelector("#favoriteBtn").disabled = true;
    renderQuestionCard(questions);
    renderActions(null, 0);
    publishQuizContext(null);
    return;
  }

  if (state.mode !== "exam" && state.mode !== "memorize") restoreCurrentDraft(question);
  if (listMode) {
    const listQuestions = currentListQuestions(questions);
    document.querySelector("#questionMeta").textContent = `${question.bankTitle} · ${question.type}题单`;
    document.querySelector("#questionStem").textContent = "当前是主观题，已切换为题单复习；选择题和判断题仍按原来的答题模式显示。";
    document.querySelector("#favoriteBtn").disabled = true;
    document.querySelector("#options").innerHTML = "";
    document.querySelector("#feedback").classList.add("hidden");
    document.querySelector("#fillWrap").classList.add("hidden");
    renderListView(listQuestions);
    renderQuestionCard(questions);
    renderActions(question, questions.length);
    publishQuizContext(question);
    document.querySelector(".actions").classList.remove("hidden");
    return;
  }
  document.querySelector(".actions").classList.remove("hidden");

  document.querySelector("#questionMeta").innerHTML = `${escapeHtml(question.bankTitle)} · 第 ${question.number} 题 · ${escapeHtml(question.type)}${question.score ? ` · ${question.score} 分` : ""}${teacherBadge(question)}`;
  const stem = document.querySelector("#questionStem");
  stem.textContent = question.stem;
  const stemMedia = document.createElement("div");
  stemMedia.className = "stem-media";
  renderImages(stemMedia, question.images);
  if (stemMedia.childElementCount) stem.after(stemMedia);
  document.querySelector("#favoriteBtn").textContent = state.progress.favorites[question.id] ? "★" : "☆";
  document.querySelector("#favoriteBtn").disabled = false;
  const notice = document.querySelector("#questionNotice");
  if (question.revisionNote) {
    notice.classList.remove("hidden");
    notice.innerHTML = `<details><summary>题目勘误与修订依据</summary><p><strong>原题内容：</strong>${formatStudyText(question.originalStem || question.stem)}</p><p><strong>修订说明：</strong>${formatStudyText(question.revisionNote)}</p></details>`;
  } else { notice.classList.add("hidden"); notice.innerHTML = ""; }

  renderOptions(question);
  renderFeedback(question);
  renderQuestionCard(questions);
  renderActions(question, questions.length);
  publishQuizContext(question);
}

function ensureListView() {
  if (document.querySelector("#listView")) return;
  const feedback = document.querySelector("#feedback");
  if (!feedback) return;
  const list = document.createElement("div");
  list.id = "listView";
  list.className = "list-view hidden";
  feedback.after(list);
}

function renderListView(questions) {
  const list = document.querySelector("#listView");
  list.innerHTML = "";
  const grouped = questions.reduce((result, question) => {
    const key = question.type || "题目";
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(question);
    return result;
  }, new Map());

  grouped.forEach((items, type) => {
    const section = document.createElement("section");
    section.className = "question-list-section";
    section.innerHTML = `<div class="list-section-title"><strong>${escapeHtml(type)}</strong><span>${items.length} 题</span></div>`;
    items.forEach((question) => section.appendChild(renderListQuestion(question)));
    list.appendChild(section);
  });
}

function renderListQuestion(question) {
  const article = document.createElement("article");
  article.className = `list-question ${/分析|设计/.test(question.type || "") ? "major-question" : ""}`;
  article.id = `question-${question.id}`;

  const head = document.createElement("div");
  head.className = "list-question-head";
  head.innerHTML = `
    <span>${question.number}</span>
    <div class="list-stem">${formatStudyText(question.stem)}</div>
    <button class="mini-btn" type="button">${state.progress.favorites[question.id] ? "取消收藏" : "收藏"}</button>
  `;
  head.querySelector("button").addEventListener("click", () => {
    if (state.progress.favorites[question.id]) delete state.progress.favorites[question.id];
    else state.progress.favorites[question.id] = { at: Date.now() };
    saveProgress();
    render();
  });
  article.appendChild(head);
  if (/分析|设计|SQL/.test(question.type || "")) renderImageAttachments(article, question.images);
  else renderImages(article, question.images);

  if (question.options.length) {
    const options = document.createElement("div");
    options.className = "list-options";
    question.options.forEach((option) => {
      const row = document.createElement("div");
      row.className = "list-option";
      row.innerHTML = `<span>${escapeHtml(option.label)}</span><em>${escapeHtml(option.text)}</em>`;
      renderImages(row, option.images, "option-images");
      options.appendChild(row);
    });
    article.appendChild(options);
  }

  if (state.mode === "memorize") {
    article.appendChild(renderListAnswer(question));
  } else {
    const answerArea = document.createElement("div");
    answerArea.className = "list-write";
    answerArea.innerHTML = `
      <textarea placeholder="在这里写下你的作答内容"></textarea>
      <button class="soft mini-answer-btn" type="button">看答案</button>
    `;
    const draftBox = answerArea.querySelector("textarea");
    draftBox.value = String(state.progress.drafts?.[question.id]?.text || "");
    draftBox.addEventListener("input", () => {
      state.progress.drafts[question.id] = { ...(state.progress.drafts[question.id] || {}), text: draftBox.value, submitted: false, updatedAt: Date.now() };
      saveProgress();
    });
    if (state.progress.drafts?.[question.id]?.revealed) answerArea.appendChild(renderListAnswer(question));
    answerArea.querySelector("button").addEventListener("click", () => {
      if (answerArea.querySelector(".list-answer")) return;
      state.sessionCard[question.id] = "answered";
      state.progress.drafts[question.id] = { ...(state.progress.drafts[question.id] || {}), submitted: true, revealed: true, updatedAt: Date.now() };
      saveProgress();
      answerArea.appendChild(renderListAnswer(question));
      renderQuestionCard(currentQuestions());
    });
    article.appendChild(answerArea);
  }

  return article;
}

function mountSelfAssessment(container, question) {
  if (!container || !question || !isSubjectiveQuestion(question) || state.mode === "memorize") return;
  const current = state.progress.selfAssessments?.[question.id] || "";
  const box = document.createElement("div");
  box.className = "self-assessment";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "自评掌握程度");
  box.innerHTML = `<strong>自评掌握程度</strong><div class="self-assessment-options">${[
    ["mastered", "已掌握"], ["partial", "部分掌握"], ["review", "还需练习"],
  ].map(([value, label]) => `<button type="button" class="mini-btn ${current === value ? "active" : ""}" data-assessment="${value}" aria-pressed="${current === value}">${label}</button>`).join("")}</div>`;
  box.querySelectorAll("[data-assessment]").forEach((button) => button.addEventListener("click", () => recordSelfAssessment(question, button.dataset.assessment)));
  container.appendChild(box);
}

function recordSelfAssessment(question, assessment) {
  if (!question || !["mastered", "partial", "review"].includes(assessment)) return;
  state.progress.selfAssessments[question.id] = assessment;
  const draft = state.progress.drafts[question.id] || {};
  const answer = question.options?.length ? draft.answer || "" : draft.text || "";
  state.progress.attempts[question.id] = Number(state.progress.attempts[question.id] || 0) + 1;
  state.sessionCard[question.id] = assessment === "mastered" ? "correct" : assessment === "partial" ? "answered" : "wrong";
  if (assessment === "mastered") {
    delete state.progress.wrong[question.id];
    if (state.filter === "wrong") state.keepVisibleIds.add(question.id);
  } else {
    state.progress.wrong[question.id] = { at: Date.now(), answer, mastery: assessment };
    state.keepVisibleIds.delete(question.id);
  }
  saveProgress("自评已保存");
  render();
}

function renderListAnswer(question) {
  const answer = document.createElement("div");
  answer.className = "list-answer";
  const notice = renderAnswerNotice(question);
  answer.innerHTML = `${notice}<strong>参考答案</strong><div class="answer-body">${formatStudyText(question.answer || "暂无答案")}</div>${question.explanation && question.explanation !== question.answer ? `<div class="answer-note">${formatStudyText(question.explanation)}</div>` : ""}`;
  renderImages(answer, question.answerImages);
  renderImages(answer, question.explanationImages);
  mountSelfAssessment(answer, question);
  return answer;
}

function formatStudyText(value) {
  return escapeHtml(value)
    .replace(/\r?\n/g, "<br>")
    .replace(/\s+(?=(?:[一二三四五六七八九十]+、|\d+[、.．]|[A-Z]．|[A-Z]\.|[ABCDEF]、|①|②|③|④|⑤|⑥|⑦|⑧|⑨|要求|例如|答题要点|答：))/g, "<br>")
    .replace(/(?<!<br>)(?=(?:[ABCDEF]．|[ABCDEF]、|①|②|③|④|⑤|⑥|⑦|⑧|⑨))/g, "<br>")
    .replace(/；/g, "；<br>");
}

function renderAnswerNotice(question) {
  if (!question.answerNotice) return "";
  const disputed = Boolean(question.disputed);
  const badge = disputed ? `<span class="dispute-badge">⚠ 有争议</span>` : "";
  return `<div class="answer-notice${disputed ? " is-dispute" : ""}">${badge}${formatStudyText(question.answerNotice)}</div>`;
}

function teacherBadge(question) {
  return question.answerNotice && /^老师解读：/.test(question.answerNotice) ? `<span class="teacher-badge">老师解读</span>` : "";
}

function renderBanks() {
  const list = document.querySelector("#bankList");
  list.innerHTML = "";
  const groups = state.banks.reduce((result, bank) => {
    const group = bankGroupName(bank);
    if (!result.has(group)) result.set(group, []);
    result.get(group).push(bank);
    return result;
  }, new Map());

  groups.forEach((banks, group) => {
    const selectedCount = banks.filter((bank) => state.selectedBankIds.has(bank.id)).length;
    const questionCount = banks.reduce((sum, bank) => sum + bank.questionCount, 0);
    const collapsed = state.collapsedGroups.has(group);
    const section = document.createElement("section");
    section.className = `bank-group ${collapsed ? "collapsed" : ""}`;

    const header = document.createElement("button");
    header.className = "bank-group-head";
    header.type = "button";
    header.innerHTML = `
      <span class="bank-group-arrow">${collapsed ? "›" : "⌄"}</span>
      <strong>${escapeHtml(group)}</strong>
      <em>${selectedCount}/${banks.length} 已选 · ${questionCount} 题</em>
    `;
    header.addEventListener("click", () => {
      if (state.collapsedGroups.has(group)) state.collapsedGroups.delete(group);
      else state.collapsedGroups.add(group);
      renderBanks();
    });
    section.appendChild(header);

    const body = document.createElement("div");
    body.className = "bank-group-body";
    banks.forEach((bank) => {
      const button = document.createElement("button");
      button.className = `bank-card ${state.selectedBankIds.has(bank.id) ? "active" : ""}`;
      button.innerHTML = `<strong>${escapeHtml(bank.title)}</strong><span>${bank.questionCount} 题 · ${bank.answeredCount} 题有答案</span>`;
      button.addEventListener("click", () => {
        persistCurrentDraft();
        if (state.selectedBankIds.has(bank.id)) {
          state.selectedBankIds.delete(bank.id);
        } else {
          state.selectedBankIds.add(bank.id);
        }
        resetRun();
        render();
        persistPracticeLocation(currentQuestion());
        // Keep the mobile drawer open so users can select multiple question banks
        // in one pass. It can still be closed with the menu button, backdrop, or Escape.
      });
      body.appendChild(button);
    });
    section.appendChild(body);
    list.appendChild(section);
  });

  const total = state.banks.reduce((sum, bank) => sum + bank.questionCount, 0);
  document.querySelector("#bankSummary").textContent = `${state.banks.length} 个题库，共 ${total} 题`;
  document.querySelector("#selectedCount").textContent = state.selectedBankIds.size ? `${state.selectedBankIds.size} 个已选` : "未选课程";
}

function shuffleCurrentQuestions() {
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  if (state.shuffledIds) {
    state.shuffledIds = null;
    resetPosition();
    render();
    persistPracticeLocation(currentQuestion());
    announceStatus("已恢复题库原始顺序", "success");
    return;
  }
  const questions = currentQuestions();
  if (questions.length < 2) return;
  const ids = questions.map((question) => question.id);
  for (let index = ids.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [ids[index], ids[swapIndex]] = [ids[swapIndex], ids[index]];
  }
  if (ids.every((id, index) => id === questions[index].id)) {
    ids.push(ids.shift());
  }
  state.shuffledIds = ids;
  resetPosition();
  render();
  persistPracticeLocation(currentQuestion());
  announceStatus("题目顺序已随机，可点击“恢复原顺序”还原", "success");
}
function shuffleArray(values) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  if (result.length > 1 && result.every((value, index) => value === values[index])) {
    result.push(result.shift());
  }
  return result;
}

function shuffleCurrentOptions() {
  const questions = currentQuestions();
  const maps = {};
  questions.forEach((question) => {
    if (question.options.length > 1) maps[question.id] = shuffleArray(optionLabels(question));
  });
  if (!Object.keys(maps).length) return;
  state.optionsShuffled = true;
  state.optionShuffleMaps = maps;
  state.selected = new Set();
  state.submitted = false;
  if (state.mode === "exam") {
    state.examAnswers = {};
    state.examFinished = false;
    state.examResult = null;
    state.examQuestionIds = null;
    applyExamQuestionLimit();
  }
  document.querySelector("#fillAnswer").value = "";
  render();
  if (state.mode !== "exam") persistPracticeLocation(currentQuestion());
}

function renderRecords() {
  const list = document.querySelector("#recordList");
  const wrongIds = Object.keys(state.progress.wrong);
  const favoriteIds = Object.keys(state.progress.favorites);
  const ids = state.recordView === "wrong" ? wrongIds : state.recordView === "favorite" ? favoriteIds : [...new Set([...wrongIds, ...favoriteIds])];
  const questionsById = new Map(allQuestions().map((question) => [question.id, question]));
  const records = ids.map((id) => questionsById.get(id)).filter((question) => question && (!state.selectedBankIds.size || state.selectedBankIds.has(question.bankId)));

  document.querySelector("#recordTitle").textContent = state.recordView === "wrong" ? "错题本" : state.recordView === "favorite" ? "收藏夹" : "题目本";
  document.querySelector("#showAllRecords").textContent = state.recordView === "all" ? "全部" : "返回";
  list.innerHTML = "";

  if (!records.length) {
    const total = state.recordView === "wrong" ? wrongIds.length : state.recordView === "favorite" ? favoriteIds.length : wrongIds.length + favoriteIds.length;
    const label = state.recordView === "wrong" ? "错题" : state.recordView === "favorite" ? "收藏" : "错题或收藏";
    const title = total ? `当前课程范围没有${label}` : `还没有${label}`;
    const hint = total ? "可切换到全部课程查看已有记录。" : "完成练习或收藏题目后，记录会显示在这里。";
    list.innerHTML = `<div class="empty"><strong>${title}</strong><p>${hint}</p>${total && state.selectedBankIds.size ? `<button id="showAllCourseRecords" class="mini-btn" type="button">查看全部课程</button>` : ""}</div>`;
    list.querySelector("#showAllCourseRecords")?.addEventListener("click", () => { state.selectedBankIds.clear(); render(); });
    return;
  }

  records.forEach((question) => {
    const row = document.createElement("div");
    const marks = [
      state.progress.wrong[question.id] ? "错题" : "",
      state.progress.favorites[question.id] ? "收藏" : "",
    ].filter(Boolean).join(" · ");
    row.className = "record-item";
    row.innerHTML = `
      <button class="record-open" type="button">
        <span>${escapeHtml(marks)}</span>
        <strong>${escapeHtml(question.bankTitle)} · 第 ${question.number} 题</strong>
        <em>${escapeHtml(question.stem)}</em>
      </button>
      <div class="record-tools">
        <button class="record-delete record-retry" data-id="${question.id}" type="button">重新作答</button>
        <button class="record-delete record-explain" data-id="${question.id}" type="button">看解析</button>
        ${state.progress.wrong[question.id] ? `<button class="record-delete" data-kind="wrong" data-id="${question.id}" type="button">移出错题</button>` : ""}
        ${state.progress.favorites[question.id] ? `<button class="record-delete" data-kind="favorite" data-id="${question.id}" type="button">取消收藏</button>` : ""}
      </div>
    `;
    row.querySelector(".record-open").addEventListener("click", () => jumpToQuestion(question.id, false));
    row.querySelector(".record-retry").addEventListener("click", () => jumpToQuestion(question.id, false));
    row.querySelector(".record-explain").addEventListener("click", () => jumpToQuestion(question.id, true));
    row.querySelectorAll(".record-delete[data-kind]").forEach((button) => {
      button.addEventListener("click", (event) => { event.stopPropagation(); removeRecord(button.dataset.id, button.dataset.kind); });
    });
    list.appendChild(row);
  });
}

function removeRecord(id, kind) {
  const bucket = kind === "wrong" ? "wrong" : "favorites";
  state.deleteUndo = { id, bucket, value: structuredClone(state.progress[bucket][id]), at: Date.now() };
  delete state.progress[bucket][id];
  saveProgress("记录已删除，可在 8 秒内撤销");
  const undo = document.querySelector("#undoRecordBtn");
  if (undo) { undo.hidden = false; undo.textContent = `撤销删除：${kind === "wrong" ? "错题" : "收藏"}`; clearTimeout(state.deleteUndo.timer); state.deleteUndo.timer = setTimeout(() => { state.deleteUndo = null; undo.hidden = true; }, 8000); }
  if (state.keepVisibleId === id) state.keepVisibleId = null;
  state.keepVisibleIds.delete(id);
  const questions = currentQuestions();
  if (state.index >= questions.length) state.index = Math.max(0, questions.length - 1);
  render();
}

function undoRecordDelete() {
  if (!state.deleteUndo) return;
  const { id, bucket, value } = state.deleteUndo;
  state.progress[bucket][id] = value;
  state.deleteUndo = null;
  const undo = document.querySelector("#undoRecordBtn");
  if (undo) undo.hidden = true;
  saveProgress("删除已撤销");
  render();
}

function renderOptions(question) {
  const wrap = document.querySelector("#options");
  wrap.innerHTML = "";
  const fillWrap = document.querySelector("#fillWrap");
  const answerBox = document.querySelector("#fillAnswer");
  const showWrittenBox = state.mode !== "memorize" && needsWrittenAnswer(question);
  fillWrap.classList.toggle("hidden", !showWrittenBox);
  fillWrap.classList.toggle("essay-wrap", showWrittenBox && !/填空/.test(question.type || ""));
  answerBox.placeholder = /填空/.test(question.type || "") ? "输入你的答案" : "在这里写下你的作答内容";

  displayedOptions(question).forEach((option) => {
    const button = document.createElement("button");
    const selected = state.selected.has(option.label);
    const labels = displayedAnswerLabels(question);
    let status = "";
    if ((state.submitted || state.mode === "memorize") && question.hasAnswer) {
      if (labels.includes(option.label)) status = "correct";
      else if (selected) status = "wrong";
    }
    button.type = "button";
    button.className = `option ${selected ? "selected" : ""} ${status}`;
    button.setAttribute("aria-pressed", String(selected));
    button.setAttribute("aria-label", `${option.label}：${option.text}${selected ? "（已选）" : ""}`);
    const content = document.createElement("span");
    content.className = "option-content";
    const text = document.createElement("span");
    text.className = "option-text";
    text.innerHTML = formatStudyText(option.text);
    content.appendChild(text);
    renderImages(content, option.images, "option-images");
    button.innerHTML = `<span class="label">${option.label}</span>`;
    button.appendChild(content);
    button.addEventListener("click", () => chooseOption(question, option.label));
    wrap.appendChild(button);
  });
}

function questionCardStatus(question) {
  if (state.mode === "exam") {
    if (state.examFinished && state.examResult) {
      const item = state.examResult.review.find((reviewItem) => reviewItem.id === question.id);
      if (!item || item.gradable !== true) return "neutral";
      return item.correct ? "correct" : "wrong";
    }
    return state.examAnswers[question.id] ? "answered" : "empty";
  }
  if (state.mode === "practice") {
    const draft = state.progress.drafts?.[question.id];
    if (state.sessionCard[question.id]) return state.sessionCard[question.id];
    if (state.progress.selfAssessments?.[question.id] === "mastered") return "correct";
    if (state.progress.wrong?.[question.id]) return "wrong";
    return draft?.submitted ? "answered" : "empty";
  }
  return "empty";
}

function jumpByIndex(index) {
  state.mobileCardOpen = false;
  const question = currentQuestion();
  if (state.mode === "exam" && question) { state.examAnswers[question.id] = getUserAnswer(question); saveExamDraft(); }
  else persistCurrentDraft(question);
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  state.index = index;
  const next = currentQuestion();
  const nextAnswer = state.mode === "exam" && next ? state.examAnswers[next.id] || "" : "";
  state.selected = new Set(nextAnswer.split("").filter(Boolean));
  state.submitted = state.mode === "exam" && state.examFinished;
  document.querySelector("#fillAnswer").value = nextAnswer;
  render();
  if (state.mode !== "exam") persistPracticeLocation(currentQuestion());
}

function renderQuestionCard(questions) {
  const card = document.querySelector("#questionCard");
  card.innerHTML = "";
  card.classList.toggle("hidden", !questions.length);
  const toggle = document.querySelector("#questionCardToggle");
  toggle.hidden = !questions.length;
  toggle.setAttribute("aria-expanded", String(state.mobileCardOpen));
  toggle.textContent = `${state.mobileCardOpen ? "收起题卡" : "展开题卡"}（${state.index + 1}/${questions.length}）`;
  card.classList.toggle("mobile-collapsed", !state.mobileCardOpen);
  if (!questions.length) return;

  const title = document.createElement("div");
  title.className = "question-card-title";
  title.innerHTML = `<strong>题卡</strong><button id="resetQuestionCard" class="mini-btn" type="button" ${state.mode === "practice" ? "" : "hidden"}>重置本轮答题状态</button><span>${state.index + 1} / ${questions.length}</span>`;
  card.appendChild(title);
  title.querySelector("#resetQuestionCard").addEventListener("click", resetQuestionCardState);

  const groups = [];
  const groupMap = new Map();
  questions.forEach((question, index) => {
    const type = question.type || "未分类";
    if (!groupMap.has(type)) {
      const group = { type, items: [] };
      groupMap.set(type, group);
      groups.push(group);
    }
    groupMap.get(type).items.push({ question, index });
  });

  const grouped = document.createElement("div");
  grouped.className = "question-card-groups";
  groups.forEach((group) => {
    const section = document.createElement("section");
    section.className = "question-card-group";

    const head = document.createElement("div");
    head.className = "question-card-group-title";
    head.innerHTML = `<strong>${escapeHtml(group.type)}</strong><span>${group.items.length} 题</span>`;
    section.appendChild(head);

    const grid = document.createElement("div");
    grid.className = "question-card-grid";
    group.items.forEach(({ question, index }, groupIndex) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `question-chip ${questionCardStatus(question)} ${index === state.index ? "current" : ""}`;
      button.textContent = groupIndex + 1;
      button.title = `${group.type}第 ${groupIndex + 1} 题 · 原第 ${index + 1} 题`;
      button.addEventListener("click", () => jumpByIndex(index));
      grid.appendChild(button);
    });
    section.appendChild(grid);
    grouped.appendChild(section);
  });
  card.appendChild(grouped);
}

function resetQuestionCardState() {
  state.sessionCard = {};
  for (const question of currentQuestions()) {
    // The draft contains the selected options/text as well as submitted state.
    // Removing it makes the reset complete instead of only changing the chip color.
    delete state.progress.drafts[question.id];
  }
  state.selected = new Set();
  state.submitted = false;
  const fillAnswer = document.querySelector("#fillAnswer");
  if (fillAnswer) fillAnswer.value = "";
  saveProgress("本轮答题状态已重置；错题历史和收藏保留");
  render();
}

function chooseOption(question, label) {
  if (state.submitted && state.mode !== "exam") return;
  if (isMulti(question)) {
    state.selected.has(label) ? state.selected.delete(label) : state.selected.add(label);
  } else {
    state.selected = new Set([label]);
  }
  if (state.mode === "exam") {
    state.examAnswers[question.id] = [...state.selected].sort().join("");
    saveExamDraft();
    scheduleExamAnswersSave();
  } else {
    persistCurrentDraft(question);
    if (state.mode === "practice" && question.hasAnswer && !isMulti(question) && state.practiceImmediateSingle) {
      state.submitted = true;
      recordPracticeAnswer(question, getUserAnswer(question));
      persistCurrentDraft(question);
    }
  }
  render();
}

function getUserAnswer(question) {
  return question.options.length ? [...state.selected].sort().join("") : document.querySelector("#fillAnswer").value;
}

function renderFeedback(question) {
  const feedback = document.querySelector("#feedback");
  const shouldShow = state.mode === "memorize" || state.submitted;
  feedback.className = "feedback";
  feedback.classList.toggle("hidden", !shouldShow);
  if (!shouldShow) return;

  if (!question.hasAnswer) {
    feedback.innerHTML = "<strong>这道题当前题库没有参考答案。</strong><br>可以先自答，再收藏或之后补充答案。";
    return;
  }
  const answerNotice = renderAnswerNotice(question);

  if (!isAutomaticallyGradable(question)) {
    feedback.classList.add("good");
    feedback.innerHTML = `${answerNotice}<strong>主观题 · 请结合参考答案自评</strong><br>${formatStudyText(question.answer || "暂无参考答案")}${question.explanation && question.explanation !== question.answer ? `<br>${formatStudyText(question.explanation)}` : ""}`;
    renderImages(feedback, question.answerImages);
    renderImages(feedback, question.explanationImages);
    mountSelfAssessment(feedback, question);
    return;
  }

  const userAnswer = getUserAnswer(question);
  const correctAnswer = question.options.length ? displayedAnswerLabels(question).join("") : question.answer;
  if (state.mode === "memorize") {
    feedback.classList.add("good");
    feedback.innerHTML = `${answerNotice}<strong>参考答案：${escapeHtml(correctAnswer)}</strong>${question.explanation ? `<br>${formatStudyText(question.explanation)}` : ""}`;
    renderImages(feedback, question.answerImages);
    renderImages(feedback, question.explanationImages);
    return;
  }
  const correct = isAnswerCorrect(question, userAnswer);
  const unanswered = !String(userAnswer || "").trim();
  feedback.classList.add(correct ? "good" : unanswered ? "neutral" : "bad");
  const verdict = correct ? "回答正确" : unanswered ? "尚未作答" : "回答错误";
  feedback.innerHTML = `${answerNotice}<strong>${verdict} · 参考答案：${escapeHtml(correctAnswer)}</strong>${state.mode !== "memorize" ? `<br>你的答案：${escapeHtml(userAnswer || "未作答")}` : ""}${question.explanation ? `<br>${formatStudyText(question.explanation)}` : ""}`;
  renderImages(feedback, question.answerImages);
  renderImages(feedback, question.explanationImages);
}

function renderActions(question, total) {
  const optionPractice = question && state.mode === "practice" && question.options.length > 0 && !state.submitted && !isMulti(question) && state.practiceImmediateSingle;
  const listPractice = question && state.mode !== "exam" && isMajorQuestion(question);
  document.querySelector("#prevBtn").disabled = !question || (state.mode !== "exam" && state.index === 0);
  document.querySelector("#nextBtn").disabled = !question || (state.mode !== "exam" && state.index >= total - 1);
  document.querySelector("#submitBtn").classList.toggle("hidden", state.mode === "memorize" || optionPractice || listPractice);
  document.querySelector("#showAnswerBtn").classList.toggle("hidden", state.mode === "exam" || listPractice);
  document.querySelector("#submitBtn").textContent = state.mode === "exam" ? "交卷" : state.submitted ? "重新作答" : question && isMulti(question) ? `提交所选（${state.selected.size}）` : "提交答案";
  document.querySelector("#submitBtn").disabled = !question || (state.mode === "exam" && state.examServer.status === "pending");
  document.querySelector("#showAnswerBtn").disabled = !question;
}

function submitAnswer() {
  const question = currentQuestion();
  if (!question) return;
  if (state.mode !== "exam" && state.submitted) {
    state.submitted = false;
    state.selected = new Set();
    document.querySelector("#fillAnswer").value = "";
    state.progress.drafts[question.id] = { answer: "", text: "", submitted: false, revealed: false, updatedAt: Date.now() };
    saveProgress("已重置本题作答");
    render();
    return;
  }

  if (state.mode === "exam") {
    state.examAnswers[question.id] = getUserAnswer(question);
    const examQuestions = currentQuestions();
    const answered = examQuestions.filter((item) => String(state.examAnswers[item.id] || "").trim()).length;
    const unanswered = examQuestions.length - answered;
    const pendingSelf = examQuestions.filter((item) => !isAutomaticallyGradable(item)).length;
    if (!confirm(`确认交卷？\n总题数：${examQuestions.length}\n已作答：${answered}\n未作答：${unanswered}\n待自评主观题：${pendingSelf}\n\n交卷后可查看客观题结果并自评主观题。`)) return;
    finishExam();
    return;
  }

  state.submitted = true;
  if (!isAutomaticallyGradable(question)) {
    state.sessionCard[question.id] = "answered";
  } else {
    recordPracticeAnswer(question, getUserAnswer(question));
  }
  persistCurrentDraft(question);
  render();
}

function recordPracticeAnswer(question, userAnswer) {
  if (!isAutomaticallyGradable(question)) return;
  const correct = isAnswerCorrect(question, userAnswer);
  const savedAnswer = question.options?.length ? currentOriginalChoiceAnswer(question) : userAnswer;
  state.sessionCard[question.id] = correct ? "correct" : "wrong";
  state.progress.attempts[question.id] = (state.progress.attempts[question.id] || 0) + 1;
  if (correct) {
    delete state.progress.wrong[question.id];
    if (state.filter === "wrong") state.keepVisibleIds.add(question.id);
  } else {
    state.progress.wrong[question.id] = { at: Date.now(), answer: savedAnswer };
    state.keepVisibleIds.delete(question.id);
  }
  saveProgress();
}

async function finishExam() {
  if (!["inProgress", "unknown"].includes(state.examServer.status) || !state.examServer.examId) return;
  const questions = currentQuestions();
  const answers = questions.map((question) => {
    const chosen = state.examAnswers[question.id] || "";
    const canonical = question.options.length ? chosen.split("").map((label) => displayedOptions(question).find((option) => option.label === label)?.originalLabel || label).join("") : chosen;
    return { id: question.id, answer: canonical };
  });
  await submitServerExam(answers);
}

function renderExamResult() {
  const result = document.querySelector("#examResult");
  if (!state.examFinished || !state.examResult) {
    result.classList.add("hidden");
    return;
  }

  const questionsById = new Map(allQuestions().map((question) => [question.id, question]));
  const { checkedCount, correctCount, review } = state.examResult;
  const rate = checkedCount ? Math.round((correctCount / checkedCount) * 100) : 0;
  const rows = review
    .map((item, index) => {
      const question = questionsById.get(item.id);
      if (!question) return "";
      const status = !item.gradable ? "待自评" : !String(item.userAnswer || "").trim() ? "未作答" : item.correct ? "正确" : "错误";
      const cls = !item.gradable ? "neutral" : !String(item.userAnswer || "").trim() ? "neutral" : item.correct ? "ok" : "no";
      const mapOriginalToDisplay = (value) => question.options.length
        ? displayedOptions(question).filter((option) => String(value || "").includes(option.originalLabel)).map((option) => option.label).join("")
        : String(value || "");
      const correctOriginal = item.correctAnswer || question.answer || "";
      const userDisplay = mapOriginalToDisplay(item.userAnswer || "");
      const correctDisplay = mapOriginalToDisplay(correctOriginal);
      const optionNote = question.options.length && state.optionsShuffled ? `（原始标识：${escapeHtml(item.userAnswer || "无")}）` : "";
      return `<button class="review-row ${cls}" data-question-id="${item.id}">
        <span>${index + 1}</span>
        <strong>${status}</strong>
        <em>${escapeHtml(question.stem)}</em>
        <small>你的答案：${escapeHtml(userDisplay || "未作答")} ${optionNote} · 参考答案：${escapeHtml(correctDisplay || "无")}</small>
      </button>`;
    })
    .join("");

  result.classList.remove("hidden");
  result.innerHTML = `
    <div class="result-head">
      <div>
        <p class="meta">考试完成</p>
        <h2>${correctCount} / ${checkedCount} 自动判分正确</h2>
        <p>共 ${review.length} 题 · 自动判分 ${checkedCount} 题 · 待自评 ${review.filter((item) => !item.gradable).length} 题 · 未作答 ${review.filter((item) => item.gradable && !String(item.userAnswer || "").trim()).length} 题</p>
      </div>
      <div class="rate">${rate}%</div>
    </div>
    <div class="review-list">${rows}</div>
    <button id="newExamBtn" class="soft" type="button">重新组卷</button>
  `;

  result.querySelector("#newExamBtn").addEventListener("click", () => {
    const priorScope = state.progress.examDraft?.bankIds;
    const validBankIds = new Set(state.banks.map((bank) => bank.id));
    state.selectedBankIds = new Set(Array.isArray(priorScope) && priorScope.length ? priorScope.filter((id) => validBankIds.has(id)) : [...validBankIds]);
    state.filter = "all"; state.recordView = "all"; state.search = ""; state.typeFilter = "all"; state.onlyUnanswered = false;
    document.querySelector("#questionSearch").value = ""; document.querySelector("#typeFilter").value = "all"; document.querySelector("#onlyUnanswered").checked = false;
    state.examScopeBankIds = [...state.selectedBankIds];
    state.progress.examDraft = null;
    saveProgress("已准备重新组卷");
    prepareExamMode();
  });
  result.querySelectorAll(".review-row").forEach((row) => {
    row.addEventListener("click", () => { const reviewItem = review.find((item) => item.id === row.dataset.questionId); state.examReviewMode = state.examServer.status === "confirmed"; jumpToQuestion(row.dataset.questionId, true, reviewItem?.userAnswer || ""); publishQuizContext(currentQuestion()); });
  });
}

function showAnswer() {
  const question = currentQuestion();
  if (question && state.mode === "practice" && needsWrittenAnswer(question) && !/填空/.test(question.type || "")) {
    state.sessionCard[question.id] = "answered";
  }
  state.submitted = true;
  persistCurrentDraft(question);
  render();
}

function go(delta) {
  state.mobileCardOpen = false;
  const question = currentQuestion();
  if (state.mode === "exam" && question) { state.examAnswers[question.id] = getUserAnswer(question); saveExamDraft(); }
  else persistCurrentDraft(question);
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  const total = currentQuestions().length;
  if (delta > 0 && state.mode !== "exam" && isMajorQuestion(question)) {
    const questions = currentQuestions();
    const type = question.type;
    while (state.index < total && questions[state.index] && isMajorQuestion(questions[state.index]) && questions[state.index].type === type) {
      state.index += 1;
    }
  } else {
    state.index += delta;
  }
  if (state.mode === "exam" && total) {
    if (state.index < 0) state.index = total - 1;
    if (state.index >= total) state.index = 0;
  }
  const next = currentQuestion();
  const nextAnswer = state.mode === "exam" && next ? state.examAnswers[next.id] || "" : "";
  state.selected = new Set(nextAnswer.split("").filter(Boolean));
  state.submitted = state.mode === "exam" && state.examFinished;
  document.querySelector("#fillAnswer").value = nextAnswer;
  render();
  if (state.mode !== "exam") persistPracticeLocation(currentQuestion());
}

function jumpToQuestion(id, reveal = false, answer = "") {
  persistCurrentDraft();
  state.keepVisibleId = null;
  state.keepVisibleIds.clear();
  const question = allQuestions().find((item) => item.id === id);
  if (!question) return;
  state.selectedBankIds = new Set([question.bankId]);
  if (state.recordView === "wrong" && state.progress.wrong[id]) state.filter = "wrong";
  else if (state.recordView === "favorite" && state.progress.favorites[id]) state.filter = "favorite";
  else state.filter = "all";
  state.mode = "practice";
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === "practice"));
  state.index = currentQuestions().findIndex((item) => item.id === id);
  if (!reveal) delete state.progress.drafts[id];
  const previousAnswer = reveal ? (answer || state.progress.wrong[id]?.answer || "") : "";
  state.selected = question.options.length
    ? new Set(displayedOptions(question).filter((option) => String(previousAnswer).includes(option.originalLabel)).map((option) => option.label))
    : new Set();
  document.querySelector("#fillAnswer").value = question.options.length ? "" : previousAnswer;
  state.submitted = reveal;
  if (reveal) state.progress.drafts[id] = { answer: question.options.length ? previousAnswer : "", text: question.options.length ? "" : previousAnswer, submitted: true, revealed: true, updatedAt: Date.now() };
  saveProgress();
  render();
  persistPracticeLocation(currentQuestion());
  document.querySelector(".question-shell").scrollIntoView({ behavior: "smooth", block: "start" });
}

function toggleFavorite() {
  const question = currentQuestion();
  if (!question) return;
  if (state.progress.favorites[question.id]) {
    delete state.progress.favorites[question.id];
    if (state.filter === "favorite") state.keepVisibleIds.add(question.id);
  } else {
    state.progress.favorites[question.id] = { at: Date.now() };
    if (state.keepVisibleId === question.id) state.keepVisibleId = null;
    state.keepVisibleIds.delete(question.id);
  }
  saveProgress();
  render();
}

function closeSidebarDrawer() {
  document.querySelector("#appSidebar")?.classList.remove("mobile-open");
  document.querySelector("#appSidebar")?.removeAttribute("aria-modal");
  document.querySelector("#appSidebar")?.removeAttribute("role");
  const backdrop = document.querySelector("#sidebarBackdrop");
  if (backdrop) backdrop.hidden = true;
  const menu = document.querySelector("#mobileMenuBtn");
  if (menu) { menu.setAttribute("aria-expanded", "false"); menu.focus({ preventScroll: true }); }
}

function openSidebarDrawer() {
  const sidebar = document.querySelector("#appSidebar");
  const backdrop = document.querySelector("#sidebarBackdrop");
  sidebar?.classList.add("mobile-open");
  sidebar?.setAttribute("role", "dialog");
  sidebar?.setAttribute("aria-modal", "true");
  if (backdrop) backdrop.hidden = false;
  document.querySelector("#mobileMenuBtn")?.setAttribute("aria-expanded", "true");
  sidebar?.querySelector(".bank-group-head")?.focus({ preventScroll: true });
}

function exportLearningRecord() {
  const safeProgress = structuredClone(state.progress);
  if (safeProgress.examDraft) {
    const { questionIds, answers, index, optionShuffleMaps, optionsShuffled, bankIds, updatedAt, submittedResult } = safeProgress.examDraft;
    safeProgress.examDraft = { questionIds, answers, index, optionShuffleMaps, optionsShuffled, bankIds, updatedAt, submittedResult };
  }
  const backup = { format: "quiz-learning-record", version: 1, exportedAt: new Date().toISOString(), dataVersion: state.progress.schemaVersion || 4, progress: safeProgress };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `quiz-learning-record-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announceStatus("学习记录备份已导出（仅本机记录和偏好，不含 AI 身份或凭据）。", "success");
}

async function importLearningRecord(file) {
  const previous = structuredClone(state.progress);
  try {
    const doc = JSON.parse(await file.text());
    const incoming = doc?.format === "quiz-learning-record" ? doc.progress : doc;
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming) || Number(doc?.version || 0) > 1) throw new Error("文件格式或版本不受支持。");
    const known = new Set(allQuestions().map((question) => question.id));
    const knownCount = (bucket) => Object.keys(incoming[bucket] || {}).filter((id) => known.has(id)).length;
    const unknown = ["wrong", "favorites", "attempts", "drafts", "selfAssessments"].reduce((sum, bucket) => sum + Object.keys(incoming[bucket] || {}).filter((id) => !known.has(id)).length, 0);
    const incomingCount = ["wrong", "favorites", "attempts", "drafts", "selfAssessments"].reduce((sum, bucket) => sum + knownCount(bucket), 0);
    let added = 0, updated = 0;
    for (const bucket of ["wrong", "favorites", "attempts", "drafts", "selfAssessments"]) for (const id of Object.keys(incoming[bucket] || {})) if (known.has(id)) { if (Object.hasOwn(previous[bucket] || {}, id)) updated += 1; else added += 1; }
    const strategy = confirm(`导入预览：预计新增 ${added} 项、更新 ${updated} 项；${unknown} 项对应题目已不存在并将跳过。匹配记录共 ${incomingCount} 项。

确定 = 合并（重复导入不会重复累加作答次数）
取消 = 继续选择是否覆盖`);
    let next;
    if (strategy) {
      next = structuredClone(previous);
      for (const bucket of ["wrong", "favorites", "drafts", "selfAssessments"]) {
        for (const [id, value] of Object.entries(incoming[bucket] || {})) if (known.has(id)) next[bucket][id] = value;
      }
      for (const [id, value] of Object.entries(incoming.attempts || {})) if (known.has(id)) next.attempts[id] = Math.max(Number(previous.attempts[id] || 0), Number(value || 0));
      next.preferences = { ...previous.preferences, ...(incoming.preferences || {}) };
      next.location = incoming.location || previous.location;
    } else {
      if (!confirm(`将以备份覆盖当前本机记录。${incomingCount} 条可识别记录将恢复，当前错题、收藏、草稿和统计会被替换。确定覆盖吗？`)) return;
      next = { ...previous, wrong: {}, favorites: {}, attempts: {}, drafts: {}, selfAssessments: {}, preferences: { ...previous.preferences, ...(incoming.preferences || {}) }, location: incoming.location || null };
      for (const bucket of ["wrong", "favorites", "attempts", "drafts", "selfAssessments"]) for (const [id, value] of Object.entries(incoming[bucket] || {})) if (known.has(id)) next[bucket][id] = value;
    }
    next.schemaVersion = 4;
    state.progress = next;
    if (!saveProgress()) { state.progress = previous; throw new Error("浏览器存储失败，已保留导入前的数据。"); }
    render();
    announceStatus(`导入完成：${incomingCount} 条可匹配记录；${unknown} 条未知题目记录已跳过。`, "success");
  } catch (error) {
    state.progress = previous;
    announceStatus(`导入失败：${error.message}`, "error");
    alert(`导入失败：${error.message}`);
  }
}

async function boot() {
  const data = window.__QUESTION_BANK_DATA__;
  if (!data || !Array.isArray(data.banks)) throw new Error("question bank data missing");
  state.banks = data.banks;
  state.selectedBankIds = new Set();
  state.collapsedGroups = new Set(state.banks.map((bank) => bankGroupName(bank)));
  const all = allQuestions();
  const typeSelect = document.querySelector("#typeFilter");
  [...new Set(all.map((question) => normalizeQuestionType(question.type)))].sort().forEach((type) => { const option = document.createElement("option"); option.value = type; option.textContent = type; typeSelect.appendChild(option); });
  state.practiceImmediateSingle = state.progress.preferences.singleImmediate !== false;
  document.querySelector("#singleImmediatePref").checked = state.practiceImmediateSingle;
  const location = state.progress.location;
  if (location && typeof location === "object") {
    const validBankIds = new Set(state.banks.map((bank) => bank.id));
    state.selectedBankIds = new Set((location.bankIds || []).filter((id) => validBankIds.has(id)));
    state.filter = ["all", "wrong", "favorite"].includes(location.filter) ? location.filter : "all";
    state.mode = ["practice", "memorize"].includes(location.mode) ? location.mode : "practice";
    state.search = String(location.search || "");
    state.typeFilter = String(location.typeFilter || "all");
    state.onlyUnanswered = Boolean(location.onlyUnanswered);
    document.querySelector("#questionSearch").value = state.search;
    document.querySelector("#typeFilter").value = state.typeFilter;
    document.querySelector("#onlyUnanswered").checked = state.onlyUnanswered;
    state.shuffledIds = Array.isArray(location.shuffledIds) ? location.shuffledIds : null;
    state.optionsShuffled = Boolean(location.optionsShuffled);
    state.optionShuffleMaps = location.optionShuffleMaps && typeof location.optionShuffleMaps === "object" ? location.optionShuffleMaps : {};
    const resumedQuestions = currentQuestions();
    const resumeIndex = resumedQuestions.findIndex((question) => question.id === location.questionId);
    state.index = resumeIndex >= 0 ? resumeIndex : 0;
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === state.mode));
    announceStatus("已恢复上次练习位置和草稿", "success");
  }

  document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => setMode(tab.dataset.mode)));
  document.querySelector("#submitBtn").addEventListener("click", submitAnswer);
  document.querySelector("#showAnswerBtn").addEventListener("click", showAnswer);
  document.querySelector("#prevBtn").addEventListener("click", () => go(-1));
  document.querySelector("#nextBtn").addEventListener("click", () => go(1));
  document.querySelector("#favoriteBtn").addEventListener("click", toggleFavorite);
  document.querySelector("#shuffleBtn").addEventListener("click", shuffleCurrentQuestions);
  document.querySelector("#shuffleOptionsBtn").addEventListener("click", shuffleCurrentOptions);
  document.querySelector("#allOnly").addEventListener("click", () => {
    persistCurrentDraft();
    state.keepVisibleId = null;
    state.filter = "all";
    state.recordView = "all";
    resetRun();
    render();
    persistPracticeLocation(currentQuestion());
  });
  document.querySelector("#wrongOnly").addEventListener("click", () => {
    persistCurrentDraft();
    state.keepVisibleId = null;
    state.filter = "wrong";
    state.recordView = "wrong";
    resetRun();
    render();
    persistPracticeLocation(currentQuestion());
  });
  document.querySelector("#favoriteOnly").addEventListener("click", () => {
    persistCurrentDraft();
    state.keepVisibleId = null;
    state.filter = "favorite";
    state.recordView = "favorite";
    resetRun();
    render();
    persistPracticeLocation(currentQuestion());
  });
  document.querySelector("#showAllRecords").addEventListener("click", () => {
    state.keepVisibleId = null;
    state.recordView = "all";
    state.filter = "all";
    resetRun();
    render();
    persistPracticeLocation(currentQuestion());
  });
  document.querySelector("#clearProgress").addEventListener("click", () => {
    const wrong = Object.keys(state.progress.wrong).length, favorites = Object.keys(state.progress.favorites).length, attempts = Object.keys(state.progress.attempts).length;
    if (confirm(`确定清空本机学习记录吗？将删除 ${wrong} 条错题、${favorites} 条收藏、${attempts} 项作答统计及草稿/位置。AI 显示偏好不会删除。建议先导出备份。`)) {
      const preferences = state.progress.preferences;
      clearTimeout(state.deleteUndo?.timer);
      state.deleteUndo = null;
      const undo = document.querySelector("#undoRecordBtn"); if (undo) undo.hidden = true;
      state.progress = { schemaVersion: 4, wrong: {}, favorites: {}, attempts: {}, drafts: {}, selfAssessments: {}, preferences, location: null, examDraft: null };
      saveProgress("本机学习记录已清空");
      resetRun();
      render();
    }
  });
  document.querySelector("#exportProgress").addEventListener("click", exportLearningRecord);
  document.querySelector("#importProgressFile").addEventListener("change", (event) => { const [file] = event.target.files || []; if (file) importLearningRecord(file); event.target.value = ""; });
  document.querySelector("#undoRecordBtn")?.addEventListener("click", undoRecordDelete);
  document.querySelector("#singleImmediatePref").addEventListener("change", (event) => { state.practiceImmediateSingle = event.target.checked; state.progress.preferences.singleImmediate = state.practiceImmediateSingle; saveProgress("单选判分偏好已保存"); });
  document.querySelector("#questionSearch").addEventListener("input", (event) => {
    persistCurrentDraft();
    state.search = event.target.value;
    const position = event.target.selectionStart;
    render();
    const input = document.querySelector("#questionSearch"); input.focus({ preventScroll: true }); input.setSelectionRange(position, position);
    persistPracticeLocation(currentQuestion());
  });
  document.querySelector("#typeFilter").addEventListener("change", (event) => { persistCurrentDraft(); state.typeFilter = event.target.value; render(); persistPracticeLocation(currentQuestion()); });
  document.querySelector("#onlyUnanswered").addEventListener("change", (event) => { persistCurrentDraft(); state.onlyUnanswered = event.target.checked; render(); persistPracticeLocation(currentQuestion()); });
  document.querySelector("#clearFilters").addEventListener("click", () => { persistCurrentDraft(); state.search = ""; state.typeFilter = "all"; state.onlyUnanswered = false; document.querySelector("#questionSearch").value = ""; document.querySelector("#typeFilter").value = "all"; document.querySelector("#onlyUnanswered").checked = false; render(); persistPracticeLocation(currentQuestion()); });
  document.querySelector("#questionCardToggle").addEventListener("click", () => {
    state.mobileCardOpen = !state.mobileCardOpen;
    renderQuestionCard(currentQuestions());
    if (state.mobileCardOpen) document.querySelector("#questionCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
    else document.querySelector("#questionCardToggle").focus({ preventScroll: true });
  });
  document.querySelector("#mobileMenuBtn").addEventListener("click", () => document.querySelector("#appSidebar").classList.contains("mobile-open") ? closeSidebarDrawer() : openSidebarDrawer());
  document.querySelector("#sidebarBackdrop").addEventListener("click", closeSidebarDrawer);
  document.addEventListener("keydown", (event) => {
    const sidebar = document.querySelector("#appSidebar");
    if (!sidebar.classList.contains("mobile-open")) return;
    if (event.key === "Escape") { event.preventDefault(); closeSidebarDrawer(); return; }
    if (event.key === "Tab") {
      const focusables = [...sidebar.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')].filter((item) => !item.hidden && item.offsetParent);
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("pagehide", () => { if (state.mode !== "exam") persistCurrentDraft(); else saveExamDraft(); });
  document.querySelector("#fillAnswer").addEventListener("input", () => {
    const question = currentQuestion();
    if (state.mode === "exam" && question) { state.examAnswers[question.id] = document.querySelector("#fillAnswer").value; saveExamDraft(); scheduleExamAnswersSave(); }
    else persistCurrentDraft(question);
    publishQuizContext(question);
  });
  document.querySelector("#applyExamSizeBtn").addEventListener("click", () => {
    if (state.mode === "exam") startConfiguredExam();
  });
  render();
  window.dispatchEvent(new CustomEvent("quiz:ready"));
}

boot().catch((error) => {
  document.querySelector("#questionStem").textContent = "题库加载失败，请确认 data/question-banks.js 是否存在。";
  console.error(error);
});


