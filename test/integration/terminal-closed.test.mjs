// Real Pi with forms closed without an answer: one closed in a session, which stays closed after a reload and a resume,
// and one an opted-in package asked, which gets a settlement receipt instead of an answer.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { missing, repo, runPi, STARTED, WAITING } from "../helpers/terminal.mjs";

test("a question closed without an answer stays closed after reload and resume", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  const closed = "Closed by the asking agent. Settled in: records/cache-storage.md";
  const listed = "Which storage should the cache use?: Closed by the asking agent.";
  const initial = await runPi({
    withInstalled: false,
    extra: [join(repo, "test", "helpers", "settled-session.ts")],
    captureName: "settled-question-stock",
    script: ["Ready for other work."],
    steps: [
      STARTED,
      { send: "This is a separate topic.\r" },
      { until: "Ready for other work." },
      { send: "/reload\r" },
      STARTED,
      { until: closed },
      { snap: "closed-card" },
      { send: "/decisions\r" },
      { until: listed },
      { snap: "closed-list" },
      { send: "/answer Use disk\r" },
      { snap: "after-answer" },
    ],
  });
  assert.equal(initial.screens.ok, true, JSON.stringify(initial.screens));
  assert.ok(
    initial.screens.snapshots["closed-card"].some((/** @type {string} */ line) => line.includes("╭─DECISION:")),
  );
  assert.equal(initial.requests.length, 1, "only the separate topic reached the model");
  const resumed = await runPi({
    withInstalled: false,
    resumeRoot: initial.root,
    captureName: "settled-question-resume",
    steps: [STARTED, { until: closed }, { send: "/decisions\r" }, { until: listed }, { snap: "closed" }],
  });
  assert.equal(resumed.screens.ok, true, JSON.stringify(resumed.screens));
  for (const screen of Object.values({ ...initial.screens.snapshots, ...resumed.screens.snapshots })) {
    const text = /** @type {string[]} */ (screen).join("\n");
    assert.doesNotMatch(text, /1\. waiting:|to answer|1\. Memory/);
  }
  assert.equal(existsSync(join(resumed.cwd, "decisions")), false);
  assert.deepEqual(resumed.requests, []);
});

test("an opted-in package receives a settlement receipt, not an answer, in real Pi", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  const reference = "records/finding-1.md";
  const receipt = `Package receipt: ${reference}. Answers: 0.`;
  const run = await runPi({
    withInstalled: false,
    extra: [join(repo, "test", "helpers", "package-settlement.ts")],
    captureName: "package-settlement-stock",
    script: [
      { tool: "example_review", args: {} },
      WAITING,
      (/** @type {any[]} */ messages) => {
        const formId = JSON.stringify(messages.filter((m) => m.role === "tool")).match(
          /Package form: (f-[0-9a-f]{16})/,
        )?.[1];
        return formId ? { tool: "decision_close", args: { formId, reference } } : "Form ID missing.";
      },
      "The finding is settled.",
    ],
    steps: [
      STARTED,
      { send: "Show the review finding.\r" },
      { until: "Memory (recommended)" },
      { until: WAITING },
      { send: "\u001b" },
      { until: "+D to answer" },
      { send: "Close the form for the settled finding.\r" },
      { until: "The finding is settled." },
      { until: "Closed by the session's agent." },
      { send: "/check-review-receipt\r" },
      { until: receipt },
      { snap: "closed" },
      { send: "/reload\r" },
      STARTED,
      { send: "/check-review-receipt replay\r" },
      { until: receipt },
      { snap: "replay" },
    ],
  });
  assert.equal(run.screens.ok, true, JSON.stringify(run.screens));
  assert.equal(run.requests.length, 4, "closure and replay did not start a turn");
  assert.equal(existsSync(join(run.cwd, "decisions")), false);
  for (const snapshot of Object.values(run.screens.snapshots)) {
    assert.doesNotMatch(/** @type {string[]} */ (snapshot).join("\n"), /1\. waiting:|\+D to answer|1\. Memory/);
  }
});
