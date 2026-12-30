// A real /reload in real Pi: one just after a decision is filed, and one with a question still open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ASK, missing, runPi, STARTED, TO_FILED, WAITING } from "../helpers/terminal.mjs";

// A reload in the middle of the package's work: Pi shuts the old instance down and makes its pi and context throw.
// Pi exits on an error thrown from a callback, so a timer or a filing that outlives the old instance must not touch it.
test("a reload just after a decision is filed leaves Pi running", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  const run = await runPi({
    withInstalled: false,
    captureName: "reload-after-filing-stock",
    script: [ASK, WAITING, "Noted, using Disk.", "Still here."],
    steps: [
      ...TO_FILED,
      { send: "/reload\r" },
      // The new instance has started. The marker went away at the first prompt.
      STARTED,
      // Past the 8 seconds after which the old instance's timer clears the "decision filed" status. That timer draws
      // nothing once the instance is gone, so there is nothing on the screen to wait for.
      { wait: 11 },
      { send: "Are you there?\r" },
      { until: "Still here.", timeout: 30 },
      { snap: "after" },
    ],
  });
  assert.equal(
    run.screens.ok,
    true,
    JSON.stringify(run.screens.failed ?? run.screens.error ?? "") + (run.screens.screen ?? []).join("\n"),
  );
  assert.doesNotMatch(run.screens.snapshots.after.join("\n"), /uncaughtException/);
});

test("a question still open at a reload comes back set aside, and the answer given after it reaches the model", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  const run = await runPi({
    withInstalled: false,
    captureName: "reload-open-question-stock",
    script: [ASK, "I'll keep going while you decide.", "Noted, using Disk."],
    steps: [
      STARTED,
      { send: "Ask me how to store the cache\r" },
      { until: "DECISION:", timeout: 40 },
      { until: "keep going", timeout: 30 },
      // Typed while the panel is open, a command goes to the prompt.
      { send: "/reload\r" },
      // The new instance has started, so the reminder below is the one it draws.
      STARTED,
      { until: "+D to answer", timeout: 20 },
      { snap: "reminder" },
      { send: "\u001bd" },
      { until: "Type your own answer", timeout: 20 },
      // It comes back on the row it was left on, the first; 2 selects Disk.
      { send: "2" },
      { until: "→ 2. Disk" },
      { send: "\r" },
      { until: "Noted, using Disk.", timeout: 30 },
      { snap: "after" },
    ],
  });
  assert.equal(
    run.screens.ok,
    true,
    JSON.stringify(run.screens.failed ?? run.screens.error ?? "") + (run.screens.screen ?? []).join("\n"),
  );
  const answers = run.requests
    .flat()
    .filter((m) => m.role === "user" || m.role === "custom")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
  assert.ok(
    answers.some((t) => t.includes("Disk")),
    answers.join("\n"),
  );
});
