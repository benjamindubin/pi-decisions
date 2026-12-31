// Answers waiting to be filed are read from the session itself at every start, so the read cannot be unavailable:
// fresh sessions file what is pending and say nothing when nothing is; a store that is down gives one notice naming
// the records, never an empty list, and the next start files them.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { ANSWER_ENTRY, FILED_ENTRY } from "../../lib/desk.mjs";
import { bus, tempDir } from "../helpers/fixtures.mjs";

/**
 * A session file's entries: answers recorded, none filed, as Pi keeps them when it stopped before filing.
 * @param {any} count
 */
function pendingEntries(count) {
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const id = `dec-${"abcdef"[i].repeat(12)}`;
    const markdown = `---\nschema: "pi-decisions.record.v1"\ndecision_id: "${id}"\n---\n\n# Q${i}\n\n## Owner's answer (verbatim, captured)\n\n> Disk\n`;
    entries.push({
      type: "custom",
      id: `e${i}`,
      customType: ANSWER_ENTRY,
      data: {
        form: null,
        result: { kind: "submitted", answers: [] },
        typed: "Disk",
        answeredAt: "2026-11-09T10:00:00.000Z",
        decisions: [{ id, questionId: null, record: { id, fileName: `2026-11-09-q-${id}.md`, markdown, front: {} } }],
      },
    });
  }
  return entries;
}

/**
 * Starts the extension on a session, as Pi does after a restart, and returns what the person was told.
 * @param {any[]} entries
 * @param {any} backend
 */
function start(entries, backend) {
  const cwd = tempDir();
  const config = join(cwd, "config.json");
  writeFileSync(config, JSON.stringify({ backend }));
  process.env.PI_DECISIONS_CONFIG = config;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "5,5";
  const handlers = new Map();
  /** @type {string[]} */
  const notices = [];
  const ctx = {
    mode: "tui",
    cwd,
    isIdle: () => true,
    ui: {
      notify: (/** @type {string} */ text) => notices.push(text),
      setStatus: () => {},
      setWidget: () => {},
      onTerminalInput: () => () => {},
      custom: () => new Promise(() => {}),
    },
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getSessionId: () => "s-1",
      getSessionFile: () => null,
      getLeafId: () => null,
    },
  };
  const pi = {
    events: bus(),
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: () => {},
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data }),
    sendMessage: () => {},
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  return { notices, stop: () => handlers.get("session_shutdown")?.({}, ctx) };
}

async function until(/** @type {() => boolean} */ check, ms = 10000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  return true;
}

const filedOk = (/** @type {any[]} */ entries) =>
  new Set(entries.filter((e) => e.customType === FILED_ENTRY && e.data?.ok).map((e) => e.data.id));

test("at every fresh start, the answers still waiting are read from the session and filed, with no warning", async () => {
  for (let run = 0; run < 3; run += 1) {
    const folder = tempDir();
    const entries = pendingEntries(3);
    const s = start(entries, { kind: "folder", path: folder });
    assert.ok(await until(() => filedOk(entries).size === 3), "all three waiting answers are filed");
    assert.equal(readdirSync(folder).length, 3);
    assert.deepEqual(s.notices, [], "nothing to warn about");
    s.stop();
  }
});

test("a session with nothing waiting starts with no warning, start after start", async () => {
  for (let run = 0; run < 10; run += 1) {
    const s = start([], { kind: "folder", path: tempDir() });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(s.notices, []);
    assert.equal(
      s.notices.some((n) => /unavailable/i.test(n)),
      false,
    );
    s.stop();
  }
});

test("when the store is down, one notice names the waiting records, and the next start files them", async () => {
  const dir = tempDir();
  const broken = join(dir, "broken");
  writeFileSync(broken, "");
  const script = join(dir, "backend.sh");
  writeFileSync(
    script,
    `#!/bin/sh\nif [ -e "${broken}" ]; then echo "the store is offline" >&2; exit 1; fi\ncat > /dev/null\nexit 1\n`,
    { mode: 0o755 },
  );
  const entries = pendingEntries(2);
  const first = start(entries, { kind: "script", command: [script] });
  assert.ok(await until(() => first.notices.some((n) => /not filed/i.test(n))), "the person is told");
  await new Promise((r) => setTimeout(r, 300));
  const told = first.notices.filter((n) => /not filed/i.test(n));
  assert.equal(told.length, 1, `one notice for both records: ${JSON.stringify(first.notices)}`);
  assert.match(told[0], /dec-aaaaaaaaaaaa/);
  assert.match(told[0], /dec-bbbbbbbbbbbb/);
  assert.equal(
    first.notices.some((n) => /unavailable|no pending/i.test(n)),
    false,
    "never an empty or unavailable read",
  );
  first.stop();
  rmSync(broken);
  const folder = tempDir();
  const second = start(entries, { kind: "folder", path: folder });
  assert.ok(await until(() => filedOk(entries).size === 2), "the next start files both");
  assert.ok(existsSync(folder));
  assert.deepEqual(second.notices, []);
  second.stop();
});
