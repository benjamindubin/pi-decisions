// The shared marks file is an unchanged copy, and an interpretation's "Written by" line names the model's company by
// its official name, then the model, and the provider it came through when that has a name; never a provider id. A
// record written with the older line still reads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writtenBy } from "../../extensions/decisions.ts";
import { addInterpretation, answerSection, onlyAddsInterpretation, renderRecord } from "../../lib/record.mjs";

const file = new URL("../../lib/vendor/provider-marks.mjs", import.meta.url);
const recorded = JSON.parse(readFileSync(new URL("../../lib/vendor/provider-marks.json", import.meta.url), "utf8"));

test("the marks copy's sha256 matches provider-marks.json and the version this package carries", () => {
  const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
  assert.equal(recorded.file, "provider-marks.mjs");
  assert.equal(
    digest,
    recorded.sha256,
    "lib/vendor/provider-marks.mjs differs from the recorded copy; copy both files again",
  );
  assert.equal(recorded.version, "1.2.0");
  assert.equal(digest, "6651427a0e360bf107f75461a9783be48899c8d70763b61fbcab468ddacdc9e2");
});

test("the Written by line names the company and the model, and the provider it came through by name, never by id", () => {
  const by = (
    /** @type {string} */ provider,
    /** @type {string} */ id,
    /** @type {string | undefined} */ registered = undefined,
  ) =>
    writtenBy({
      model: { provider, id },
      modelRegistry: { getRegisteredProviderConfig: () => (registered ? { name: registered } : undefined) },
    });
  assert.equal(by("claude-sub", "claude-opus-5-5"), "Anthropic claude-opus-5-5");
  assert.equal(by("google-plan", "claude-sonnet-4-6"), "Anthropic claude-sonnet-4-6 through Google");
  assert.equal(by("openai", "gpt-6.1-sol"), "OpenAI gpt-6.1-sol");
  assert.equal(by("omlx", "GLM-5.3-Flash-oQ4e-mtp"), "Z.ai GLM-5.3-Flash-oQ4e-mtp");
  // With no company known, the model stands alone, followed by the provider's registered name when it has one.
  assert.equal(by("acme-router", "route-7"), "route-7");
  assert.equal(by("acme-router", "route-7", "Acme Router"), "route-7 through Acme Router");
  assert.equal(writtenBy({}), "an agent");
});

test("a record whose interpretation has the older Written by line still reads, and takes a new interpretation", () => {
  const record = renderRecord({
    id: "dec-abcdefabcdef",
    question: null,
    kind: "typed",
    answer: "Disk",
    note: "",
    answeredAt: "2026-11-09T15:04:05.123Z",
    capturedBy: "pi-decisions 1.0.0",
    source: {},
  });
  const old = addInterpretation(record, { text: "speed", by: "example/model-1", at: "t" });
  assert.match(old, /\nWritten by example\/model-1 at t\.\n/);
  assert.equal(answerSection(old), answerSection(record));
  const next = addInterpretation(old, {
    text: "again",
    by: "Anthropic claude-opus-5-5 (provider claude-sub)",
    at: "u",
  });
  assert.ok(onlyAddsInterpretation(old, next));
  assert.match(next, /\nWritten by Anthropic claude-opus-5-5 \(provider claude-sub\) at u\.\n/);
});
