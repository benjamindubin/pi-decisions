// The kill timer signals a process group only from a report whose whole line has arrived, and only a believable one.
// A stand-in kill function records each call, so no real process is ever signalled here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { killSwitch } from "../helpers/run-async.mjs";

const OWN_GROUP = 4242;
const COMMAND = 5000;

/** A kill switch whose kill function records the groups it was asked to kill. */
function recorded() {
  /** @type {number[]} */
  const killed = [];
  const ks = killSwitch({ kill: (group) => killed.push(group), ownGroup: OWN_GROUP });
  ks.command(COMMAND);
  return { ks, killed };
}

for (const [where, first, second] of [
  ["in the middle of the id", '{"pid": 123', "45}\n"],
  ["in the middle of the key", '{"pi', 'd": 12345}\n'],
  ["exactly at the newline", '{"pid": 12345}', "\n"],
]) {
  test(`a report split ${where}, with the timer firing between the halves, kills the program's group only once complete`, () => {
    const { ks, killed } = recorded();
    ks.stdout('{"step": {"until": "Pi has started"}}\n');
    ks.stdout(first);
    const message = ks.fire();
    assert.deepEqual(killed, [COMMAND], "only the command's group, never a partial id");
    assert.match(message, /the program's process id was never reported/);
    ks.stdout(second);
    assert.deepEqual(killed, [COMMAND, 12345], "the program's group once its report is complete");
  });
}

test("a report that arrives whole before the timer is killed with the command's group", () => {
  const { ks, killed } = recorded();
  ks.stdout('{"pid": 12345}\n{"step": {"until": "Pi has started"}}\n');
  const message = ks.fire();
  assert.deepEqual(killed, [COMMAND, 12345]);
  assert.match(message, /on step \{"until":"Pi has started"\}/);
  assert.doesNotMatch(message, /never reported/);
});

for (const [what, id] of [
  ["0", "0"],
  ["1", "1"],
  ["the test's own process group", String(OWN_GROUP)],
  ["a fraction", "123.5"],
  ["a negative number", "-7"],
]) {
  test(`a report naming ${what} is refused: no signal, and the failure names it`, () => {
    const { ks, killed } = recorded();
    ks.stdout(`{"pid": ${id}}\n`);
    const message = ks.fire();
    assert.deepEqual(killed, [COMMAND]);
    assert.match(message, new RegExp(`refused to signal process group ${id.replace(".", "\\.")}`));
  });
}

test("a command id that is not believable is refused too", () => {
  /** @type {number[]} */
  const killed = [];
  const ks = killSwitch({ kill: (group) => killed.push(group), ownGroup: OWN_GROUP });
  ks.command(OWN_GROUP);
  const message = ks.fire();
  assert.deepEqual(killed, []);
  assert.match(message, new RegExp(`refused to signal process group ${OWN_GROUP}`));
});
