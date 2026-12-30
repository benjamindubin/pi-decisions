// An interpretation made while the record's first save is still running waits for that save, then is filed as an
// interpretation of the saved record; and a session's receipts count for a revision only when they saved its bytes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk, FILED_ENTRY, REVISION_ENTRY } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { addInterpretation } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

/** A backend script that is slow on its first save and, like the folder backend, refuses other bytes for a saved id. */
/** @param {string} dir */
function slowBackend(dir) {
  const script = join(dir, "backend.mjs");
  writeFileSync(
    script,
    `import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
let input = ""; for await (const c of process.stdin) input += c;
const p = JSON.parse(input);
const target = ${JSON.stringify(dir)} + "/" + p.id + ".md";
const first = !existsSync(${JSON.stringify(dir)} + "/calls");
appendFileSync(${JSON.stringify(dir)} + "/calls", p.op + "\\n");
if (first) await new Promise((r) => setTimeout(r, 800));
if (existsSync(target) && readFileSync(target, "utf8") !== p.markdown && p.op !== "interpret") {
  console.error("already holds a different record with this id"); process.exit(1);
}
writeFileSync(target, p.markdown);
console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: target, bytes: Buffer.byteLength(p.markdown), sha256: createHash("sha256").update(p.markdown).digest("hex") }));
`,
  );
  return { kind: /** @type {const} */ ("script"), command: [process.execPath, script] };
}

test("an interpretation made during the first save is filed after it, as an interpretation", async () => {
  const dir = tempDir();
  /** @type {any[]} */
  const entries = [];
  const d = new Desk({
    version: "1.0.0",
    append: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
    backend: () => slowBackend(dir),
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [],
    show: () => new Promise(() => {}),
  });
  const checked = checkForm({
    question: "Which?",
    options: [{ label: "A" }, { label: "B" }],
    recommended: "A",
    callId: "c-1",
  });
  if (!checked.ok) throw new Error(checked.reason);
  const f = checked.form;
  const item = d.submit(f, {
    kind: "submitted",
    answers: [{ questionId: f.questions[0].id, kind: "option", answer: "B", note: "" }],
  });
  const id = item.decisions[0].id;
  await new Promise((r) => setTimeout(r, 100));
  const md = addInterpretation(/** @type {any} */ (d.byDecision.get(id)).record.markdown, {
    text: "A reading.",
    by: "a model",
    at: "2026-11-09T10:00:00Z",
  });
  const filing = await d.interpret(id, md);
  await item.filed;
  assert.equal(filing.ok, true, `the interpretation was saved: ${filing.error ?? ""}`);
  assert.match(readFileSync(join(dir, `${id}.md`), "utf8"), /A reading\./);
  const ops = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  assert.deepEqual(ops, ["write", "interpret"], "the first save finished before the interpretation was filed, as one");
});

test("a receipt for other bytes logged after a revision does not count as that revision saved", () => {
  const dir = tempDir();
  const id = "dec-abcdefabcdef";
  const original = `---\nschema: "pi-decisions.record.v1"\ndecision_id: "${id}"\n---\n\n# Q\n\n## Owner's answer (verbatim, captured)\n\n> B\n`;
  const revised = addInterpretation(original, { text: "A reading.", by: "a model", at: "2026-11-09T10:00:00Z" });
  const record = { id, fileName: `2026-11-09-q-${id}.md`, markdown: original, front: {} };
  const entries = [
    {
      type: "custom",
      customType: "pi-decisions-answer",
      data: {
        form: null,
        result: { kind: "submitted", answers: [] },
        typed: "B",
        answeredAt: "2026-11-09T10:00:00Z",
        decisions: [{ id, questionId: null, record }],
      },
    },
    { type: "custom", customType: REVISION_ENTRY, data: { id, markdown: revised } },
    // The first save's receipt, for the original bytes, landing after the revision.
    {
      type: "custom",
      customType: FILED_ENTRY,
      data: { ok: true, id, location: "/x", bytes: 1, sha256: "0".repeat(64) },
    },
  ];
  const d = new Desk({
    version: "1.0.0",
    append: () => {},
    backend: () => ({ kind: "folder", path: dir }),
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [],
    show: () => new Promise(() => {}),
  });
  const retried = d.recover(entries);
  assert.equal(retried.length, 1, "the revision is filed again, since no receipt saved its bytes");
  void readdirSync;
});
