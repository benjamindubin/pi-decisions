// Real Pi with a question that allows several choices, marked with the mouse, on stock Pi and with every installed
// package beside it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { missing, runPi, STARTED, WAITING } from "../helpers/terminal.mjs";

for (const withInstalled of [false, true]) {
  test(`mouse marks exactly once and files every choice ${withInstalled ? "with installed packages" : "on stock Pi"}`, {
    skip: missing.length ? `needs ${missing.join(", ")}` : false,
  }, async () => {
    const labels = ["Unit checks", "Lint checks", "Type checks"];
    const ask = {
      tool: "decision_ask",
      args: {
        questions: [
          {
            question: "Which checks should run?",
            options: [...labels, "None of these"].map((label) => ({ label })),
            recommended: labels,
            multiSelect: true,
          },
        ],
      },
    };
    const { screens, cwd } = await runPi({
      withInstalled,
      script: [ask, WAITING, "Checks recorded."],
      captureName: withInstalled ? "multi-select-installed" : "multi-select-stock",
      steps: [
        STARTED,
        { send: "Ask me which checks should run.\r" },
        { until: "4. [ ] None of these", timeout: 30 },
        { click: "3. [ ] Type checks" },
        { until: "3. [x] Type checks", timeout: 10 },
        { click: "1. [ ] Unit checks" },
        { until: "1. [x] Unit checks", timeout: 10 },
        { click: "2. [ ] Lint checks" },
        { until: "2. [x] Lint checks", timeout: 10 },
        { click: "2. [x] Lint checks" },
        { until: "2. [ ] Lint checks", timeout: 10 },
        { click: "2. [ ] Lint checks" },
        { until: "2. [x] Lint checks", timeout: 10 },
        { snap: "marked" },
        { send: "\r" },
        { until: "Checks recorded.", timeout: 30 },
        { until: "Filed · Details", timeout: 15 },
        { snap: "filed" },
      ],
    });
    assert.equal(screens.ok, true, JSON.stringify(screens.failed ?? "") + (screens.screen ?? []).join("\n"));
    const dir = join(cwd, "decisions");
    const names = readdirSync(dir).filter((name) => name.endsWith(".md"));
    assert.equal(names.length, 1);
    const record = readFileSync(join(dir, names[0]), "utf8");
    assert.deepEqual(
      record.match(/^> - .*$/gm),
      labels.map((label) => `> - ${label}`),
    );
  });
}
