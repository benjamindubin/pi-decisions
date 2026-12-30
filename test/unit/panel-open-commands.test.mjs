// /answer and /question typed in the prompt while a panel is open act on that panel: the person sees its question.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, REGION, STORAGE } from "../helpers/fixtures.mjs";
import { DOWN, ESC, instance, records, settle } from "../helpers/pi-session.mjs";

let calls = 0;
async function asked(/** @type {any[][]} */ ...forms) {
  const f = /** @type {any} */ (instance());
  for (const questions of forms)
    await f.tools.get("decision_ask").execute(`open-${++calls}`, { questions }, undefined, undefined, f.ctx);
  await f.type([]);
  return f;
}
const TO_PROMPT = Array(5).fill(DOWN);

test("/answer answers the question on screen in the person's words, with the note typed there", async () => {
  const f = await asked([STORAGE]);
  await f.type(["\t", ..."soon", "\t", ...TO_PROMPT]);
  await f.run("answer", "Use the disk");
  await f.until(() => records(f.s).length === 1, "the answer to be filed");
  const [record] = records(f.s);
  assert.match(record, /> Use the disk/);
  assert.match(record, /soon/);
  assert.doesNotMatch(f.screen(), /1\. Memory/, "its panel is gone");
  f.stop();
});

test("/answer on a panel with several questions files nothing and gives the panel the keys", async () => {
  const f = await asked([STORAGE, REGION]);
  await f.type(TO_PROMPT);
  await f.run("answer", "Use the disk");
  await settle();
  assert.deepEqual(records(f.s), []);
  assert.match(f.notes.join(), /2 questions still unanswered/);
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "the panel has the keys");
});

test("/question goes back to the panel on screen", async () => {
  const f = await asked([STORAGE]);
  await f.type(TO_PROMPT);
  assert.match(f.screen(), /› 5\. Chat about this instead/);
  await f.run("question");
  assert.match(f.screen(), /→ 5\. Chat about this instead/);
  assert.deepEqual(f.notes, []);
});

test("/question N shows question N and sets the panel on screen aside", async () => {
  const f = await asked([STORAGE], [REGION]);
  await f.type([ESC]);
  await settle();
  assert.match(f.screen(), /1\. East/, "the region question is on screen, the storage question set aside");
  await f.type(TO_PROMPT);
  await f.run("question", "7");
  assert.match(f.screen(), /1\. East/, "a number that names no question changes nothing");
  await f.run("question", "1");
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/);
  assert.match(f.screen(), /DECISION: Which region/, "the other one waits on its line");
});

test("/question N shows question N at once, before another question that waits its turn", async () => {
  const f = await asked([STORAGE], [REGION], [CHECKS]);
  await f.type([ESC]);
  await settle();
  assert.match(f.screen(), /1\. East/);
  await f.type(TO_PROMPT);
  await f.run("question", "1");
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, f.screen());
  // The one that waited comes next.
  await f.type(["1", "\r"]);
  await settle();
  assert.match(f.screen(), new RegExp(`${CHECKS.options[0].label}`));
});

test("/decisions says that /answer answers the question on screen, and that is what it does", async () => {
  const f = await asked([STORAGE], [REGION]);
  await f.type([ESC]);
  await settle();
  await f.run("decisions");
  assert.match(f.notes.at(-1), /1\. .*Which storage/);
  assert.match(f.notes.at(-1), /\/answer YOUR WORDS answers the question on screen/);
  await f.run("answer", "West, please");
  await f.until(() => records(f.s).length === 1, "the answer to be filed");
  assert.match(records(f.s)[0], /Which region/);
  f.stop();
});
