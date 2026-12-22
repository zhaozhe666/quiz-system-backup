import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const assistant = fs.readFileSync(new URL("../assistant.js", import.meta.url), "utf8");
const serverTests = fs.readFileSync(new URL("./server.test.mjs", import.meta.url), "utf8");

test("the quiz starts without a client-side password gate", () => {
  assert.doesNotMatch(app, /accessPassword|authSessionKey|requireAuth|unlockApp/);
  assert.doesNotMatch(html, /authGate|authForm|authPassword|auth-locked/);
  assert.match(html, /<body>\s*<main class="app" aria-hidden="false">/);
  assert.match(html, /app\.js\?v=20261222-exam-fixes/);
  assert.match(html, /styles\.css\?v=20261221-unlocked/);
  assert.doesNotMatch(styles, /auth-locked|auth-gate|auth-card/);
  assert.doesNotMatch(app, /sessionStorage/);
});

test("AI keeps its anonymous cookie and CSRF-protected write flow", () => {
  assert.match(assistant, /quiz_ai_csrf/);
  assert.match(assistant, /X-CSRF-Token/);
  assert.match(assistant, /credentials: "same-origin"/);
  assert.match(serverTests, /bootstrap issues isolated anonymous HttpOnly cookie and CSRF-protected writes/);
});
