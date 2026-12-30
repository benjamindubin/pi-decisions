// The rows the panel adds itself are not options, even when an option has the same words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PLAIN, questionCard, startState } from "../../lib/card.mjs";
import { form, STORAGE } from "../helpers/fixtures.mjs";

test("a built-in row is not marked recommended when the recommended option has its words", () => {
  for (const label of ["Explain", "Type your own answer", "Chat about this instead"]) {
    const f = form({ questions: [{ ...STORAGE, options: [{ label }, { label: "Disk" }], recommended: label }] });
    const rows = questionCard(PLAIN, f, startState(f), 100).filter((row) => row.includes(label));
    assert.equal(rows.length, 2, `the option and the built-in row: ${label}`);
    assert.deepEqual(
      rows.map((row) => row.includes("(recommended)")),
      [true, false],
      label,
    );
  }
});
