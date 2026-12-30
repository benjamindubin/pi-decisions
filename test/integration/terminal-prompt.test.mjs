// Real Pi with an open question: the person writes to the agent in the prompt under the panel, sends it, goes back up
// and answers. The panel stays on screen all the time, and no character is lost, however the terminal groups them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ASK, missing, runPi, STARTED, WAITING } from "../helpers/terminal.mjs";

const DOWN = "\u001b[B";
const UP = "\u001b[A";
// Single keys, and now and then two in one read, as a keyboard sends them.
const typed = ["w", "h", "y", " ", "no", "t", " ", "u", "se", " ", "r", "e", "di", "s", " ", "2", "?"];

for (const { name, keys, ...options } of [
  { name: "typed while the panel has the keys", keys: [], withInstalled: false },
  { name: "typed while the panel has the keys, in regular mode", keys: [], withInstalled: false, regular: true },
  { name: "typed after ↓ to the prompt", keys: [DOWN, DOWN, DOWN, DOWN, DOWN], withInstalled: false },
  { name: "typed with every installed package beside it", keys: [], withInstalled: true },
])
  test(`a message ${name} reaches the agent whole, and the open panel then takes the answer`, {
    skip: missing.length ? `needs ${missing.join(", ")}` : false,
  }, async () => {
    const { screens, requests } = await runPi({
      ...options,
      script: [ASK, WAITING, "Redis is one more service.", "Noted, using Disk."],
      captureName: `prompt-${name.replaceAll(/[^a-z]+/g, "-")}`,
      steps: [
        STARTED,
        { send: "Ask me how to store the cache\r" },
        { until: "Memory (recommended)" },
        { until: WAITING },
        ...[...keys, ...typed].map((send) => ({ send })),
        { until: "why not use redis 2?" },
        { snap: "typed" },
        { send: "\r" },
        { until: "Redis is one more service." },
        { snap: "sent" },
        { send: UP },
        { send: "2" },
        { until: "→ 2. Disk" },
        { send: "\r" },
        { until: "Noted, using Disk." },
      ],
    });
    assert.equal(screens.ok, true, JSON.stringify(screens.failed ?? "") + (screens.screen ?? []).join("\n"));
    for (const snap of ["typed", "sent"])
      assert.ok(
        screens.snapshots[snap].some((/** @type {string} */ line) => line.includes("Memory (recommended)")),
        `${snap}: the panel is still open`,
      );
    const said = requests.flat().filter((/** @type {any} */ m) => m.role === "user");
    assert.ok(JSON.stringify(said).includes("why not use redis 2?"), "the agent read the message");
  });
