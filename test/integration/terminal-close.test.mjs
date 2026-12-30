// Real Pi where the agent closes a form the person set aside, with decision_close, on stock Pi and with every installed
// package beside it.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ASK, missing, runPi, STARTED, WAITING } from "../helpers/terminal.mjs";

for (const withInstalled of [false, true]) {
  const profile = withInstalled ? "installed packages" : "stock Pi";
  test(`decision_close dismisses a real set-aside form without filing, with ${profile}`, {
    skip: missing.length ? `needs ${missing.join(", ")}` : false,
  }, async () => {
    const reference = "records/cache-storage.md";
    const closure = `Closed by the asking agent. Settled in: ${reference}`;
    const marker = "The session kept the closure.";
    const run = await runPi({
      withInstalled,
      captureName: withInstalled ? "decision-close-installed" : "decision-close-stock",
      script: [
        ASK,
        WAITING,
        (/** @type {any[]} */ messages) => {
          const toolMessages = messages.filter((m) => m.role === "tool");
          const formId = JSON.stringify(toolMessages).match(/open as (f-[0-9a-f]{16})/)?.[1];
          return formId ? { tool: "decision_close", args: { formId, reference } } : "Form ID missing.";
        },
        marker,
      ],
      steps: [
        STARTED,
        { send: "Ask me how to store the cache\r" },
        { until: "Memory (recommended)" },
        { until: WAITING },
        { send: "\u001b" },
        { until: "+D to answer" },
        { send: "This was settled in a record. Close the waiting form.\r" },
        { until: marker },
        { until: closure },
        { snap: "closed" },
        { send: "/reload\r" },
        STARTED,
        { send: "/decisions\r" },
        { until: "Which storage should the cache use?: Closed by the asking agent." },
        { snap: "reloaded" },
      ],
    });
    assert.equal(run.screens.ok, true, JSON.stringify(run.screens));
    assert.equal(existsSync(join(run.cwd, "decisions")), false);
    assert.equal(run.requests.length, 4);
    const lastTools = run.requests.at(-1)?.filter((/** @type {any} */ m) => m.role === "tool");
    assert.match(JSON.stringify(lastTools), /Closed by the asking agent/);
    for (const snapshot of Object.values(run.screens.snapshots)) {
      const text = /** @type {string[]} */ (snapshot).join("\n");
      assert.doesNotMatch(text, /1\. waiting:|\+D to answer|The person closed/);
    }
  });
}
