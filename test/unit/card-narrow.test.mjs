// A narrow terminal with the typed-answer field open draws instead of looping forever, which would freeze Pi.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const card = fileURLToPath(new URL("../../lib/card.mjs", import.meta.url));
const question = fileURLToPath(new URL("../../lib/question.mjs", import.meta.url));

test("a 12-column terminal with the typed-answer field open draws, instead of freezing", () => {
  const script = `
    import { press, questionCard, startState, PLAIN } from ${JSON.stringify(card)};
    import { checkForm } from ${JSON.stringify(question)};
    const f = checkForm({ question: "Which?", options: [{ label: "A" }, { label: "B" }], recommended: "A" }).form;
    let s = startState(f);
    for (const k of ["down", "down", "enter", "x", "y"]) s = press(f, s, k).state;
    for (let w = 1; w <= 14; w += 1) questionCard(PLAIN, f, s, w);
    console.log("drawn");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.stdout.trim(), "drawn", `the render finished: ${run.signal ?? run.stderr}`);
});
