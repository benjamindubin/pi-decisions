// The question length is a configurable count of Unicode code points, on both request paths.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkPanelSettings, loadConfig, PANEL_DEFAULTS } from "../../lib/config.mjs";
import { checkForm, LIMITS } from "../../lib/question.mjs";
import { STORAGE, tempDir } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

const input = (/** @type {string} */ question) => ({ questions: [{ ...STORAGE, question }] });

test("the default permits 500 Unicode code points and refuses the next, without limiting context", () => {
  assert.equal(PANEL_DEFAULTS.maxQuestionLength, 500);
  assert.equal(LIMITS.question, PANEL_DEFAULTS.maxQuestionLength);
  for (const ch of ["x", "é", "😀"]) {
    assert.equal(checkForm(input(ch.repeat(500))).ok, true);
    const refused = checkForm(input(ch.repeat(501)));
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /500 characters.*context.*maxQuestionLength.*settings/);
  }
  assert.equal(checkForm({ ...input("Short question?"), context: "Supporting detail. ".repeat(1000) }).ok, true);
});

test("a configured length overrides only that field, and each question in a form is checked", () => {
  assert.equal(checkForm(input("x".repeat(800)), { question: 800 }).ok, true);
  assert.equal(checkForm(input("x".repeat(801)), { question: 800 }).ok, false);
  const refused = checkForm({ questions: [STORAGE, { ...STORAGE, question: "x".repeat(501) }] });
  assert.ok(!refused.ok);
  assert.match(refused.reason, /^question 2:/);
  assert.equal(checkForm(input("x".repeat(11)), { question: 10 }).ok, false);
});

test("missing settings use the default, valid settings are loaded, and invalid values report a fallback", () => {
  const path = join(tempDir(), "config.json");
  const env = { PI_DECISIONS_CONFIG: path };
  assert.equal(loadConfig(env).maxQuestionLength, 500);
  for (const value of [1, 200, 1000]) {
    writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: value }));
    assert.equal(loadConfig(env).maxQuestionLength, value);
    assert.equal(loadConfig(env).panelProblem, undefined);
  }
  for (const value of [0, -1, 1.5, "500", null, false, [], {}]) {
    assert.match(checkPanelSettings({ maxQuestionLength: value }) ?? "", /whole number/);
    writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: value }));
    const config = loadConfig(env);
    assert.equal(config.maxQuestionLength, 500);
    assert.match(config.panelProblem ?? "", /maxQuestionLength.*whole number/);
    assert.deepEqual(config.backend, { kind: "cwd" });
  }
  writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, classifierTimeoutMs: -1, maxQuestionLength: 800 }));
  assert.equal(loadConfig(env).maxQuestionLength, 800, "bad judge settings do not reset an independent panel setting");
  assert.ok(loadConfig(env).judgeProblem);
});

for (const both of [false, true]) {
  test(`session startup warns about invalid panel settings${both ? " and judge settings independently" : " once"}`, async () => {
    const s = session();
    const path = process.env.PI_DECISIONS_CONFIG;
    assert.ok(path);
    writeFileSync(
      path,
      JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 0, ...(both ? { classifierTimeoutMs: -1 } : {}) }),
    );
    const f = instance(s);
    try {
      const warnings = [
        ...(both
          ? [
              `pi-decisions: ${path}: classifierTimeoutMs must be a number of milliseconds, 0 or more. Fix the settings file and run /reload.`,
            ]
          : []),
        `pi-decisions: ${path}: maxQuestionLength must be a whole number of characters, 1 or more. The default limit is 500. Fix the settings file. The corrected limit applies to the next question.`,
      ];
      assert.deepEqual(f.notes, warnings);
      f.emit("session_start", { reason: "resume" });
      assert.deepEqual(f.notes, [...warnings, ...warnings], "an invalid setting is warned at each session start");
      writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 800 }));
      const accepted = await f.tools
        .get("decision_ask")
        .execute("corrected", input("x".repeat(501)), undefined, undefined, f.ctx);
      assert.equal(accepted.details.asked, true, "the next question uses the correction without a reload");
      assert.deepEqual(f.notes, [...warnings, ...warnings], "asking adds no setting warning");
    } finally {
      f.stop();
    }
  });
}

test("the tool and event bus both enforce the live setting before opening a panel", async () => {
  const f = instance();
  const path = process.env.PI_DECISIONS_CONFIG;
  assert.ok(path);
  try {
    writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 12 }));
    const tool = f.tools.get("decision_ask");
    const refused = await tool.execute("length-1", input("x".repeat(13)), undefined, undefined, f.ctx);
    assert.equal(refused.details.asked, false);
    assert.match(refused.content[0].text, /12 characters/);
    f.events.emit("decision-request", {
      schema: "decision-request.v1",
      requestId: "length-bus-1",
      ...STORAGE,
      question: "x".repeat(13),
    });
    const rejected = f.events.seen.find((e) => e.channel === "decision-request-refused");
    assert.ok(rejected);
    assert.match(rejected.data.reason, /12 characters/);
    assert.equal(f.widgets.has("pi-decisions"), false);
    writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 800 }));
    const accepted = await tool.execute("length-2", input("x".repeat(700)), undefined, undefined, f.ctx);
    assert.equal(accepted.details.asked, true, "raising the setting needs no reload");
    await settle();
    assert.equal(f.widgets.has("pi-decisions"), true);
  } finally {
    f.stop();
  }
});

for (const via of ["tool", "event bus"]) {
  test(`${via} uses valid, invalid, and corrected settings between questions without new warnings`, async () => {
    const s = session();
    const path = process.env.PI_DECISIONS_CONFIG;
    assert.ok(path);
    const setLimit = (/** @type {number} */ maxQuestionLength) =>
      writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength }));
    setLimit(12);
    const f = instance(s);
    let call = 0;
    const ask = async (/** @type {number} */ length) => {
      const question = "😀".repeat(length);
      const id = `live-${++call}`;
      if (via === "tool") {
        const result = await f.tools.get("decision_ask").execute(id, input(question), undefined, undefined, f.ctx);
        return { asked: result.details.asked, reason: result.content[0].text };
      }
      f.events.emit("decision-request", { schema: "decision-request.v1", requestId: id, ...STORAGE, question });
      const reply = f.events.seen.find(
        (e) =>
          e.data?.requestId === id && ["decision-request-accepted", "decision-request-refused"].includes(e.channel),
      );
      assert.ok(reply);
      return { asked: reply.channel === "decision-request-accepted", reason: reply.data.reason };
    };
    try {
      for (const [setting, limit, accepted] of [
        [12, 12, 12],
        [0, 500, 13],
        [800, 800, 501],
      ]) {
        setLimit(setting);
        const refused = await ask(limit + 1);
        assert.equal(refused.asked, false);
        assert.match(refused.reason, new RegExp(`${limit} characters.*context.*maxQuestionLength`));
        assert.equal((await ask(accepted)).asked, true);
      }
      assert.deepEqual(f.notes, [], "a setting made invalid mid-session adds no on-ask warning");
    } finally {
      f.stop();
    }
  });
}

test("question and interpretation tools give concrete plain-language writing instructions", () => {
  const f = instance();
  try {
    const ask = f.tools.get("decision_ask");
    const rules = ask.promptGuidelines.join(" ");
    for (const expected of [/plain words/, /short.*sentences/, /context/, /changes in practice/, /internal/, /filler/])
      assert.match(rules, expected);
    assert.match(ask.parameters.properties.questions.items.properties.question.description, /self-contained/);
    assert.match(f.tools.get("decision_interpret").promptGuidelines.join(" "), /boilerplate/);
  } finally {
    f.stop();
  }
});
