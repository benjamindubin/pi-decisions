// file-transcript files only what the person typed in a Claude Code session, and refuses everything else with the
// reason.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../../lib/cli.mjs";
import { findTyped, readTranscript, typedBy } from "../../lib/transcript.mjs";
import { SCRIPT_OK, tempDir } from "../helpers/fixtures.mjs";

const human = { kind: "human" };
const lines = [
  {
    type: "assistant",
    uuid: "a-1",
    message: { role: "assistant", content: [{ type: "text", text: "Ship today, or wait for review?" }] },
  },
  {
    type: "user",
    uuid: "u-typed",
    sessionId: "s-1",
    timestamp: "2026-11-09T15:00:00Z",
    origin: human,
    message: { role: "user", content: "ship today" },
  },
  {
    type: "user",
    uuid: "u-picker",
    origin: human,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t", content: "User selected: Ship today" }],
    },
  },
  { type: "user", uuid: "u-noorigin", message: { role: "user", content: "ship today" } },
  { type: "user", uuid: "u-tool-origin", origin: { kind: "tool" }, message: { role: "user", content: "ship today" } },
  { type: "user", uuid: "u-side", isSidechain: true, origin: human, message: { role: "user", content: "ship today" } },
  { type: "assistant", uuid: "a-2", message: { role: "assistant", content: [{ type: "text", text: "I'll ship." }] } },
  {
    type: "attachment",
    uuid: "q-queued",
    attachment: { type: "queued_command", origin: human, prompt: "also tag it", timestamp: "2026-11-09T15:01:00Z" },
  },
  { type: "attachment", uuid: "q-other", attachment: { type: "file", origin: human } },
  { type: "user", uuid: "u-image", origin: human, message: { role: "user", content: [{ type: "image", source: {} }] } },
];

function transcript() {
  const dir = tempDir();
  const path = join(dir, "session.jsonl");
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n{"torn`);
  return { dir, path };
}

test("a prompt and a queued message the person typed are accepted, with the agent's question before the prompt", () => {
  const entries = readTranscript(transcript().path);
  const typed = findTyped(entries, "u-typed");
  assert.equal(typed.ok, true);
  if (!typed.ok) return;
  assert.equal(typed.text, "ship today");
  assert.equal(typed.asked, "Ship today, or wait for review?");
  assert.equal(typed.session, "s-1");
  assert.equal(findTyped(entries, "q-queued").ok, true);
});

test("empty and whitespace-only queued messages are refused, while nonempty words remain verbatim", async (t) => {
  for (const prompt of ["", " ", "\t\n"]) {
    const entry = { type: "attachment", uuid: "blank", attachment: { type: "queued_command", origin: human, prompt } };
    assert.deepEqual(typedBy(entry), { ok: false, reason: "the message holds no typed text" });
    const dir = tempDir("pi-decisions-blank-", t);
    const path = join(dir, "session.jsonl");
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: join(dir, "decisions") } }));
    writeFileSync(path, JSON.stringify(entry));
    /** @type {string[]} */
    const errors = [];
    assert.equal(
      await main(
        ["file-transcript", "--transcript", path, "--message", "blank"],
        { PI_DECISIONS_CONFIG: config },
        () => assert.fail("no receipt"),
        (text) => errors.push(text),
      ),
      1,
    );
    assert.deepEqual(errors, ["refused: the message holds no typed text"]);
    assert.equal(existsSync(join(dir, "decisions")), false);
  }
  const text = "  Ship today.\n";
  const kept = typedBy({ type: "attachment", attachment: { type: "queued_command", origin: human, prompt: text } });
  assert.ok(kept.ok);
  assert.equal(kept.text, text);
});

test("the standalone CLI runs through spaces, URL characters and a symlinked parent", (t) => {
  const dir = tempDir("pi-decisions-cli-", t);
  const root = join(dir, "package with % and #");
  mkdirSync(root);
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  for (const name of ["bin", "lib", "prompts", "messages.json"])
    cpSync(join(repo, name), join(root, name), { recursive: true });
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  const linked = join(dir, "linked-parent");
  symlinkSync(root, linked, "dir");
  const alias = join(dir, "decision-command");
  symlinkSync(join(root, "bin", "pi-decisions"), alias);
  const path = join(dir, "session.jsonl");
  writeFileSync(path, lines.map((entry) => JSON.stringify(entry)).join("\n"));
  for (const entry of [join(root, "bin", "pi-decisions"), join(linked, "bin", "pi-decisions"), alias]) {
    const usage = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    assert.equal(usage.status, 2, usage.stderr);
    assert.match(usage.stderr, /^usage: pi-decisions file-transcript/);
    const filed = spawnSync(
      process.execPath,
      [entry, "file-transcript", "--transcript", path, "--message", "u-typed"],
      {
        encoding: "utf8",
        cwd: dir,
        env: { ...process.env, PI_DECISIONS_CONFIG: join(dir, "missing.json") },
      },
    );
    assert.equal(filed.status, 0, filed.stderr);
    const receipt = JSON.parse(filed.stdout);
    assert.match(readFileSync(receipt.location, "utf8"), /> ship today/);
  }
  const imported = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(join(root, "lib", "cli.mjs")).href)})`,
      join(dir, "pi-decisions"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout + imported.stderr, "", "importing the CLI never runs main");
});

test("each kind of message the person did not type is refused with its reason", () => {
  const entries = readTranscript(transcript().path);
  const reason = (/** @type {any} */ uuid) => {
    const r = findTyped(entries, uuid);
    return r.ok ? null : r.reason;
  };
  assert.equal(reason("u-picker"), "a tool result is not a typed message");
  assert.match(reason("u-noorigin") ?? "", /origin is missing/);
  assert.match(reason("u-tool-origin") ?? "", /origin is tool/);
  assert.match(reason("u-side") ?? "", /subagent/);
  assert.match(reason("a-2") ?? "", /assistant entry/);
  assert.match(reason("q-other") ?? "", /attachment other than/);
  assert.match(reason("u-image") ?? "", /no typed text/);
  assert.match(reason("nope") ?? "", /no entry/);
  assert.equal(typedBy(null).ok, false);
});

test("without a uuid no entry is found, not the first entry that has none", () => {
  const entry = { type: "user", origin: { kind: "human" }, message: { role: "user", content: "another message" } };
  const entries = [
    { line: 1, entry },
    { line: 2, entry: { ...entry, uuid: "" } },
  ];
  for (const uuid of [undefined, ""]) {
    const found = findTyped(entries, /** @type {any} */ (uuid));
    assert.deepEqual(found, { ok: false, reason: "the message has no uuid to find it by" });
  }
});

test("the command files a typed message through the backend and prints the receipt", async () => {
  const { dir, path } = transcript();
  /** @type {any[]} */
  const out = [];
  /** @type {any[]} */
  const err = [];
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const code = await main(
      ["file-transcript", "--transcript", path, "--message", "u-typed", "--title", "Shipping", "--project", "example"],
      { ...process.env, PI_DECISIONS_CONFIG: join(dir, "none.json") },
      (l) => out.push(l),
      (l) => err.push(l),
    );
    assert.equal(code, 0, err.join("\n"));
  } finally {
    process.chdir(cwd);
  }
  const receipt = JSON.parse(out[0]);
  const record = readFileSync(receipt.location, "utf8");
  assert.ok(receipt.location.startsWith(join(realpathSync(dir), "decisions")), receipt.location);
  assert.match(record, /^# Shipping$/m);
  assert.match(record, /## Owner's answer \(verbatim, captured\)\n\n> ship today\n/);
  assert.match(record, /^source_harness: "claude-code"$/m);
  assert.match(record, /^answer_kind: "typed"$/m);
});

test("file-transcript does not pass a Pi session inherited from the shell to its backend", () => {
  const { dir, path } = transcript();
  const script = join(dir, "save.cjs");
  const observed = join(dir, "session.json");
  writeFileSync(
    script,
    `${SCRIPT_OK}fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify(process.env.PI_SESSION_ID ?? null));`,
  );
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [process.execPath, script] } }));
  const command = fileURLToPath(new URL("../../bin/pi-decisions", import.meta.url));
  const ran = spawnSync(process.execPath, [command, "file-transcript", "--transcript", path, "--message", "u-typed"], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, PI_DECISIONS_CONFIG: config, PI_SESSION_ID: "inherited-session", TARGET: dir },
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(readFileSync(observed, "utf8")), null);
});

test("the command refuses a picker answer and files nothing", async () => {
  const { dir, path } = transcript();
  /** @type {any[]} */
  const err = [];
  const code = await main(
    ["file-transcript", "--transcript", path, "--message", "u-picker"],
    { ...process.env, PI_DECISIONS_CONFIG: join(dir, "none.json") },
    () => {},
    (l) => err.push(l),
  );
  assert.equal(code, 1);
  assert.match(err.join(""), /^refused: a tool result/);
});

test("the command needs its two options and a known subcommand", async () => {
  const err = [];
  assert.equal(
    await main(
      ["file-transcript", "--transcript", "x"],
      {},
      () => {},
      (l) => err.push(l),
    ),
    2,
  );
  assert.equal(
    await main(
      ["other"],
      {},
      () => {},
      (l) => err.push(l),
    ),
    2,
  );
  assert.equal(
    await main(
      ["file-transcript", "--bogus"],
      {},
      () => {},
      (l) => err.push(l),
    ),
    2,
  );
});

test("the command ends at the script's time limit when the script leaves a program running", (t) => {
  const { dir, path } = transcript();
  const pid = join(dir, "left.pid");
  const script = join(dir, "save");
  writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho $! > '${pid}'\n`, { mode: 0o755 });
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [script], timeoutMs: 500 } }));
  t.after(() => process.kill(Number(readFileSync(pid, "utf8"))));
  const command = fileURLToPath(new URL("../../bin/pi-decisions", import.meta.url));
  const args = [command, "file-transcript", "--transcript", path, "--message", "u-typed"];
  const started = Date.now();
  const ran = spawnSync(process.execPath, args, {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, PI_DECISIONS_CONFIG: config },
  });
  assert.equal(ran.status, 1, ran.stderr);
  assert.match(ran.stderr, /500 ms/);
  assert.ok(Date.now() - started < 20_000, "the command does not wait for the program the script left");
});
