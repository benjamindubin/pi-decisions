// Pi and Claude Code say the same sentence for the same outcome because both take it from lib/replies.mjs, which reads
// it from the "replies" group of messages.json. A copy of one of those sentences in either end, or under
// another group of messages.json, fails here, so the two ends cannot drift apart.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newDecisionId } from "../../lib/record.mjs";
import * as replies from "../../lib/replies.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** A distinctive part of each shared sentence, as it reads in messages.json. */
const PHRASES = [
  "waiting to be filed again",
  "still not filed",
  "list could not be updated",
  "Run /decisions retry to file again",
  "  ->  ",
  "could not be read, so /decisions leaves",
  "no longer judged",
];

test("every shared sentence is in lib/replies.mjs, and the ends hold no copy of one", () => {
  const messages = JSON.parse(readFileSync(join(repo, "messages.json"), "utf8"));
  for (const phrase of PHRASES) {
    const groups = Object.entries(messages).flatMap(([group, texts]) =>
      Object.values(texts)
        .filter((text) => text.includes(phrase))
        .map(() => group),
    );
    assert.ok(groups.includes("replies"), `lib/replies.mjs says "${phrase}"`);
    assert.deepEqual([...new Set(groups)], ["replies"], `only the replies group says "${phrase}"`);
  }
  for (const file of ["extensions/decisions.ts", "lib/claude-hook.mjs"]) {
    const text = readFileSync(join(repo, file), "utf8");
    for (const phrase of PHRASES) assert.ok(!text.includes(phrase), `${file} holds its own copy of "${phrase}"`);
  }
});

test("the shared sentences read as both ends said them before they were shared", () => {
  const id = newDecisionId();
  assert.equal(replies.retriedFiled(id, "/r/x.md"), `${id} filed: /r/x.md`);
  assert.equal(replies.stillNotFiled(id, "disk full"), `${id} still not filed: disk full`);
  assert.equal(replies.listLine(id, "/r/x.md"), `${id}  ->  /r/x.md`);
});
