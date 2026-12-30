// A later project request cannot redirect the answer to a form already waiting for the person.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { readFront } from "../../lib/record.mjs";
import { form, tempDir } from "../helpers/fixtures.mjs";

test("a pending form for project A files to A after a new request for project B", async () => {
  const root = tempDir();
  const backend = join(root, "route-project.mjs");
  writeFileSync(
    backend,
    `
import { join } from "node:path";
import { writeFolder } from ${JSON.stringify(new URL("../../lib/backend.mjs", import.meta.url).href)};
let input = "";
for await (const chunk of process.stdin) input += chunk;
const sent = JSON.parse(input);
if (!["project-a", "project-b"].includes(sent.front.project)) throw new Error("unexpected fixture project");
console.log(JSON.stringify(writeFolder(join(process.argv[2], sent.front.project), sent)));
`,
  );
  /** @type {{ form: any, release: (answer: any) => void }[]} */
  const shown = [];
  const desk = new Desk({
    version: "1.0.0",
    append: () => {},
    backend: () => ({ kind: "script", command: [process.execPath, backend, root], timeoutMs: 3000 }),
    cwd: () => root,
    source: () => ({ harness: "pi", session: "fixture-session" }),
    retryDelaysMs: [],
    show: (form) => new Promise((release) => shown.push({ form, release })),
  });
  let requestedProject = "project-a";
  const first = desk.ask(form({ project: requestedProject, callId: "call-a" }));
  assert.equal(first.status, "open");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 1);

  requestedProject = "project-b";
  const second = desk.ask(form({ project: requestedProject, callId: "call-b" }));
  assert.equal(second.status, "open");
  assert.equal(desk.waiting, 1);
  assert.equal(shown[0].form.project, "project-a");
  shown[0].release({ kind: "submitted", answers: [{ kind: "option", answer: "Disk", note: "" }] });
  const answered = await first.done;
  const [receipt] = await answered.filed;
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  assert.equal(answered.decisions[0].record.front.project, "project-a");
  const folderA = join(root, "project-a");
  const files = readdirSync(folderA);
  assert.equal(files.length, 1);
  const record = readFileSync(join(folderA, files[0]), "utf8");
  assert.equal(readFront(record).project, "project-a");
  assert.match(record, /> Disk\n/);
  assert.equal(existsSync(join(root, "project-b")), false, "A's answer never creates B's output folder");

  assert.equal(shown.length, 2);
  assert.equal(shown[1].form.project, "project-b");
  shown[1].release({ kind: "closed", answers: [] });
  assert.deepEqual((await second.done).decisions, []);
});
