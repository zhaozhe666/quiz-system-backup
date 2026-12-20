const SUBJECTIVE_TYPES = /简答|分析|设计|论述|综合|改错|连线|SQL/i;
const SEMANTIC_TEXT_TYPES = /正规|正则|regex|表达式|代码|SQL|路径|HTML|标签/i;

export function isSubjectiveQuestion(question = {}) {
  return question.gradingMode === "self" || SUBJECTIVE_TYPES.test(String(question.type || ""));
}

export function isAutomaticallyGradable(question = {}) {
  if (question.gradingMode === "self" || !question.hasAnswer) return false;
  if (Array.isArray(question.options) && question.options.length) return true;
  return question.gradingMode === "exact" || /填空/.test(String(question.type || "")) && !isSubjectiveQuestion(question);
}

function choiceLabels(question) {
  return (question.options || []).map((option) => String(option.label || "").trim().toLocaleUpperCase()).filter(Boolean);
}

export function normalizeChoiceAnswer(value, question) {
  const labels = choiceLabels(question).sort((a, b) => b.length - a.length);
  if (!labels.length) return "";
  const source = (Array.isArray(value) ? value.join("") : String(value ?? "")).toLocaleUpperCase();
  const result = new Set();
  let cursor = 0;
  while (cursor < source.length) {
    if (/\s|[,，、;；|/]/u.test(source[cursor])) { cursor += 1; continue; }
    const label = labels.find((candidate) => source.startsWith(candidate, cursor));
    if (!label) return "";
    result.add(label);
    cursor += label.length;
  }
  return [...result].sort().join("");
}

export function mapDisplayedChoiceAnswer(value, displayedOptions = []) {
  const selected = new Set(String(Array.isArray(value) ? value.join("") : value ?? "").toLocaleUpperCase().split(""));
  return displayedOptions.filter((option) => selected.has(String(option.label || "").toLocaleUpperCase())).map((option) => String(option.originalLabel || option.label || "")).join("");
}

export function normalizeWrittenAnswer(value, question = {}) {
  let answer = String(value ?? "").normalize("NFC").trim();
  if (!answer) return "";
  if (SEMANTIC_TEXT_TYPES.test(`${question.type || ""} ${question.stem || ""}`)) return answer;
  return answer.replace(/\s+/gu, " ").toLocaleUpperCase();
}

export function acceptedAnswers(question = {}) {
  const explicit = Array.isArray(question.acceptedAnswers) ? question.acceptedAnswers : [];
  return [...new Set([question.answer, ...explicit].filter((value) => typeof value === "string" && value.trim()))];
}

export function isAnswerCorrect(question, userAnswer) {
  if (!isAutomaticallyGradable(question)) return null;
  if (Array.isArray(question.options) && question.options.length) {
    const expected = normalizeChoiceAnswer(question.answer, question);
    const actual = normalizeChoiceAnswer(userAnswer, question);
    return Boolean(actual) && actual === expected;
  }
  const actual = normalizeWrittenAnswer(userAnswer, question);
  if (!actual) return false;
  return acceptedAnswers(question).some((candidate) => normalizeWrittenAnswer(candidate, question) === actual);
}
