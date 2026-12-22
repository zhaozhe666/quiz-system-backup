import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { isAnswerCorrect, isAutomaticallyGradable, mapDisplayedChoiceAnswer, normalizeChoiceAnswer, normalizeWrittenAnswer } from "../data/grading-rules.mjs";

const doc = JSON.parse(fs.readFileSync(new URL("../data/question-banks.json", import.meta.url), "utf8"));
const questions = new Map(doc.banks.flatMap((bank) => bank.questions.map((question) => [question.id, question])));

test("fill answers preserve slashes, regex operators, brackets, and meaningful punctuation", () => {
  const bs = questions.get("javaweb-第二章-Web应用构建和部署基础-11");
  assert.equal(isAnswerCorrect(bs, "B/S"), true);
  assert.equal(isAnswerCorrect(bs, "B"), false);
  const regex = questions.get("编译原理客观题-25");
  assert.equal(isAnswerCorrect(regex, "(a|b)*ab"), true);
  assert.equal(isAnswerCorrect(regex, "(a|b)ab"), false);
  assert.equal(normalizeWrittenAnswer("<td> / (a|b)*ab + 1.5", { type: "正规式填空题" }), "<td> / (a|b)*ab + 1.5");
});

test("only explicitly curated synonyms are accepted; text is never split on punctuation", () => {
  const q = { type: "填空题", hasAnswer: true, answer: "first/second", acceptedAnswers: ["first", "second"] };
  assert.equal(isAnswerCorrect(q, "first"), true);
  assert.equal(isAnswerCorrect(q, "second"), true);
  assert.equal(isAnswerCorrect({ ...q, acceptedAnswers: [] }, "first"), false);
  assert.equal(isAnswerCorrect(questions.get("编译原理客观题-69"), "哈希搜索"), true);
  assert.equal(isAnswerCorrect(questions.get("编译原理客观题-57"), "ab-c/"), true);
  assert.equal(isAnswerCorrect(questions.get("编译原理客观题-93"), "[0-9]"), true);
});

test("multi-select answers use sets and duplicate labels do not change correctness", () => {
  const q = { type: "多选题", hasAnswer: true, answer: "A、C", options: [{ label: "A" }, { label: "B" }, { label: "C" }] };
  assert.equal(normalizeChoiceAnswer("C,A,A", q), "AC");
  assert.equal(isAnswerCorrect(q, ["C", "A", "A"]), true);
  assert.equal(isAnswerCorrect(q, "A,B"), false);
});

test("shuffled display labels map back to original option labels before grading", () => {
  const q = { type: "单选题", hasAnswer: true, answer: "A", options: [{ label: "A" }, { label: "B" }, { label: "C" }] };
  const displayed = [{ label: "A", originalLabel: "C" }, { label: "B", originalLabel: "A" }, { label: "C", originalLabel: "B" }];
  assert.equal(mapDisplayedChoiceAnswer("B", displayed), "A");
  assert.equal(isAnswerCorrect(q, mapDisplayedChoiceAnswer("B", displayed)), true);
  assert.equal(mapDisplayedChoiceAnswer("A", displayed), "C");
  assert.equal(isAnswerCorrect(q, mapDisplayedChoiceAnswer("A", displayed)), false);
});

test("subjective and SQL questions require self-assessment and are excluded from automatic denominator", () => {
  const q = { type: "简答题", hasAnswer: true, answer: "参考答案" };
  const sql = { type: "SQL填空题", hasAnswer: true, answer: "SELECT * FROM t" };
  assert.equal(isAutomaticallyGradable(q), false);
  assert.equal(isAutomaticallyGradable(sql), false);
  assert.equal(isAnswerCorrect(q, "参考答案"), null);
});

test("JavaWeb Chapter 6 question 6 follows platform answer A and retains the strict-semantic ambiguity", () => {
  const q6 = questions.get("javaweb-第六章-高级Servlet-6");
  const q7 = questions.get("javaweb-第六章-高级Servlet-7");
  assert.equal(q6?.type, "判断题");
  assert.equal(q6?.answer, "A");
  assert.match(q6.answerNotice, /平台判分答案：A（正确）/);
  assert.match(q6.answerNotice, /严格技术语义歧义：B（错误）/);
  assert.equal(q7?.answer, "B", "Chapter 6 question 7 remains unchanged");
});

test("JavaWeb answer revisions from exam 30612 are reflected in the question bank", () => {
  const firstChapterQuestion = questions.get("javaweb-第一章-网页开发基础-6");
  assert.deepEqual(firstChapterQuestion?.options.map(({ label, text }) => [label, text]), [
    ["A", "<tr>"], ["B", "<td>"], ["C", "<thead>"], ["D", "<th>"],
  ]);
  assert.equal(firstChapterQuestion?.answer, "D");

  const sessionJudgment = questions.get("javaweb-第四章-会话与会话技术-7");
  const existingSession = questions.get("javaweb-第四章-会话与会话技术-13");
  const removeAttribute = questions.get("javaweb-第四章-会话与会话技术-14");
  assert.equal(sessionJudgment?.answer, "A");
  assert.equal(existingSession?.answer, "C");
  assert.equal(removeAttribute?.answer, "D");
  for (const [question, correct, previous] of [
    [sessionJudgment, "A", "B"], [existingSession, "C", "A"], [removeAttribute, "D", "C"],
  ]) {
    assert.equal(isAnswerCorrect(question, correct), true);
    assert.equal(isAnswerCorrect(question, previous), false);
  }
  assert.equal(sessionJudgment?.disputed, undefined);
  assert.equal(existingSession?.disputed, undefined);
  assert.equal(removeAttribute?.disputed, undefined);
});

test("canonical JSON, browser data, SQL overlay, and custom bank copies stay aligned", () => {
  const browserSource = fs.readFileSync(new URL("../data/question-banks.js", import.meta.url), "utf8");
  const browserData = JSON.parse(browserSource.slice(browserSource.indexOf("=") + 1).trim().replace(/;\s*$/, ""));
  assert.deepEqual(browserData, doc);
  const patch = fs.readFileSync(new URL("../data/database-sql-layout-fix.js", import.meta.url), "utf8");
  const customDir = new URL("../data/custom-banks/", import.meta.url);
  for (const file of fs.readdirSync(customDir)) {
    if (!file.endsWith(".json")) continue;
    const custom = JSON.parse(fs.readFileSync(new URL(`../data/custom-banks/${file}`, import.meta.url), "utf8").replace(/^\uFEFF/, ""));
    const canonical = doc.banks.find((bank) => bank.id === custom.id);
    assert.ok(canonical, `${file} should correspond to a canonical bank`);
    if (file === "database-review.json") {
      const window = { __QUESTION_BANK_DATA__: { banks: [structuredClone(custom)] } };
      vm.runInNewContext(patch, { window });
      const fixed = JSON.parse(JSON.stringify(window.__QUESTION_BANK_DATA__.banks[0]));
      assert.deepEqual(fixed, canonical, `${file} plus its compatibility overlay should match canonical data`);
    } else {
      assert.deepEqual(custom, canonical, `${file} should match its canonical bank`);
    }
  }
});
