import test from "node:test";
import assert from "node:assert/strict";
import {
  RUNCOMPUTER_FREE_MODEL,
  RUNCOMPUTER_MODEL_ID,
  RUNCOMPUTER_MAX_TOKENS,
  buildRuncomputerRequest,
  isRuncomputerModelId,
  parseRuncomputerReply,
  runcomputerFailure,
} from "./runcomputerLogic.mjs";
import { parseRequestedWorks, classifyBotImageText } from "./telegramAiAssistantLogic.mjs";

test("Runcomputer request is locked to the free model with room for reasoning", () => {
  const req = buildRuncomputerRequest({
    prompt: "ابحث في مصادر خارجية عن بن تن // غامبول",
    contextSummary: "سياق البوت",
  });
  assert.equal(req.model, "deepseek-v4.1-flash-1017");
  assert.equal(req.model, RUNCOMPUTER_FREE_MODEL);
  assert.ok(req.max_tokens >= 2000);
  assert.equal(req.max_tokens, RUNCOMPUTER_MAX_TOKENS);
  assert.equal(req.messages[0].role, "system");
  assert.match(req.messages[1].content, /مصادر خارجية/);
  assert.equal(isRuncomputerModelId(RUNCOMPUTER_MODEL_ID), true);
  assert.equal(isRuncomputerModelId("runcomputer:deepseek-v4-pro"), false);
  assert.equal(isRuncomputerModelId("gemini:gemini-3.5-flash-lite"), false);
});

test("Runcomputer reply parsing ignores reasoning and handles empty/429 failures", () => {
  assert.equal(
    parseRuncomputerReply({ choices: [{ message: { content: "  {\"works\":[]}  ", reasoning_content: "thinking" } }] }),
    "{\"works\":[]}",
  );
  assert.equal(parseRuncomputerReply({ choices: [{ message: { content: null, reasoning_content: "thinking" } }] }), "");
  assert.match(runcomputerFailure(429, { error: { message: "rate limited" } }), /429/);
});

test("multi-work and screenshot-request parsing still feed the AI cleanup path", () => {
  const works = parseRequestedWorks("طلب: بن تن // غامبول // Jewelpet");
  assert.equal(works.length, 3);
  const shot = classifyBotImageText(
    "طلب عمل جديد\nالتصنيف: كرتون\nالاسم: بن تن // غامبول\nالمستخدم: test\nحذف الحلقة من التطبيق",
  );
  assert.equal(shot.kind, "screenshot_requests");
  assert.ok(shot.works.length >= 2);
});
