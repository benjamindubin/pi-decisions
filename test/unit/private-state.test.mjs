// What pi-decisions keeps of the person's words outside the records folder is private to the user, whatever the umask:
// Claude Code's hook state (queued notices and agent notes, the judge's copy of each prompt, the session's list of
// records, its markers) and setup's install record. Folders are 0700 and files 0600, and a folder or file left wider by
// an earlier version is tightened at the next write there. Pi keeps nothing of the kind outside its own session.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { judgeInBackground, keepForJudge, publish, stateFolder } from "../../lib/claude-hook.mjs";
import { appendPrivate, writePrivate } from "../../lib/private.mjs";
import { tempDir, until, untilExit } from "../helpers/fixtures.mjs";
import { instance, records, session } from "../helpers/pi-session.mjs";
import { standIn } from "../helpers/stand-in.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOOK = join(repo, "lib", "claude-hook.mjs");
process.umask(0o022);

/**
 * Every folder and file under a folder, the folder included, with its permission bits.
 * @param {string} root
 * @returns {{ path: string, folder: boolean, mode: number }[]}
 */
function walk(root) {
  const out = [{ path: root, folder: true, mode: statSync(root).mode & 0o777 }];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push({ path, folder: false, mode: statSync(path).mode & 0o777 });
  }
  return out;
}

/** @param {string} root */
function assertPrivate(root) {
  for (const { path, folder, mode } of walk(root))
    assert.equal(mode, folder ? 0o700 : 0o600, `${path} is ${mode.toString(8)}`);
}

test("Claude Code's hook state is private under umask 022, and state left wider is tightened", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const dir = tempDir("pi-decisions-umask-", t);
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      backend: { kind: "folder", path: join(dir, "records") },
      classifier: { url: server.url, model: "m" },
    }),
  );
  const transcript = join(dir, "session.jsonl");
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  const folder = stateFolder("s-1", env);
  // An earlier version's state, wider than private.
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  for (const level of [folder, dirname(folder), dirname(dirname(folder))]) chmodSync(level, 0o755);
  writeFileSync(join(folder, "filed.jsonl"), "", { mode: 0o644 });
  const event = (/** @type {string} */ prompt, /** @type {string} */ id) => ({
    session_id: "s-1",
    transcript_path: transcript,
    cwd: dir,
    prompt_id: id,
    hook_event_name: "UserPromptSubmit",
    prompt,
  });
  const child = spawn(process.execPath, [HOOK, "user-prompt-submit"], { env, stdio: ["pipe", "ignore", "ignore"] });
  untilExit(t, child);
  child.stdin.end(JSON.stringify(event("/decide keep the cache", "p-1")));
  await new Promise((r) => child.on("close", r));
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: "user", uuid: "u-2", promptId: "p-2", sessionId: "s-1", origin: { kind: "human" }, message: { role: "user", content: "drop the logs" } })}\n`,
  );
  assert.equal(await judgeInBackground(event("drop the logs", "p-2"), { env }), "filed");
  // The judge's copy of a prompt it may never file, written before the judge starts.
  assert.ok(existsSync(keepForJudge(event("an ordinary prompt", "p-3"), env)));
  assertPrivate(join(dir, "state", "pi-decisions"));
});

test("setup's install record and its folder are private under umask 022", (t) => {
  const dir = tempDir("pi-decisions-umask-setup-", t);
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), "--restore-claude-code"], {
    encoding: "utf8",
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(dir, "config.json"),
    },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assertPrivate(join(dir, ".local", "state", "pi-decisions"));
});

test("in Pi, judging and filing under umask 022 keep nothing of the person's words outside the records folder", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const s = session();
  const state = join(s.cwd, "state");
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = saved;
  });
  const config = join(s.cwd, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "cwd" }, classifier: { url: server.url, model: "m" } }));
  process.env.PI_DECISIONS_CONFIG = config;
  const f = instance(s);
  f.emit("input", { source: "interactive", text: "go with plan B" });
  await f.run("decide", "keep the cache");
  await until(() => records(s).length === 2, "both records");
  assert.deepEqual(
    readdirSync(s.cwd).sort(),
    ["config.json", "decisions"],
    "nothing but the records folder and the test's settings",
  );
  assert.equal(existsSync(state), false);
});

test("a record kept after a failed save, and its folder, are private under umask 022", async (t) => {
  const dir = tempDir("pi-decisions-umask-kept-", t);
  const records = join(dir, "records");
  // Every save fails: the records folder is a file.
  writeFileSync(records, "not a folder");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: records } }));
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  const child = spawn(process.execPath, [HOOK, "user-prompt-submit"], { env, stdio: ["pipe", "ignore", "ignore"] });
  untilExit(t, child);
  child.stdin.end(
    JSON.stringify({
      session_id: "s-1",
      transcript_path: join(dir, "session.jsonl"),
      cwd: dir,
      prompt_id: "p-1",
      hook_event_name: "UserPromptSubmit",
      prompt: "/decide keep the cache",
    }),
  );
  await new Promise((r) => child.on("close", r));
  const kept = join(stateFolder("s-1", env), "unfiled");
  assert.equal(readdirSync(kept).length, 1, "the record is kept");
  assertPrivate(join(dir, "state", "pi-decisions"));
});

/**
 * Runs `work` with some of Node's file functions replaced, then puts the real ones back.
 * @param {Record<string, (real: any) => any>} replacements
 * @param {() => void} work
 */
function withFs(replacements, work) {
  const all = /** @type {any} */ (fs);
  const real = Object.fromEntries(Object.keys(replacements).map((name) => [name, all[name]]));
  for (const [name, make] of Object.entries(replacements)) all[name] = make(real[name]);
  syncBuiltinESMExports();
  try {
    work();
  } finally {
    Object.assign(all, real);
    syncBuiltinESMExports();
  }
}

for (const [name, write] of /** @type {const} */ ([
  ["writePrivate", writePrivate],
  ["appendPrivate", appendPrivate],
]))
  test(`${name} makes a more open file private before the words go in, also behind a link`, (t) => {
    const dir = tempDir("pi-decisions-umask-order-", t);
    const target = join(dir, "real.txt");
    const link = join(dir, "link.txt");
    symlinkSync(target, link);
    for (const path of [target, link]) {
      writeFileSync(target, "", { mode: 0o644 });
      chmodSync(target, 0o644);
      /** The file's mode right after each write to it. @type {number[]} */
      const modes = [];
      const noting =
        (/** @type {any} */ real) =>
        (/** @type {any} */ to, /** @type {any[]} */ ...rest) => {
          const result = real(to, ...rest);
          modes.push((typeof to === "number" ? fstatSync(to) : statSync(to)).mode & 0o777);
          return result;
        };
      withFs({ writeFileSync: noting, appendFileSync: noting, writeSync: noting }, () => write(path, "my words"));
      assert.ok(modes.length > 0);
      assert.deepEqual(
        modes.filter((mode) => mode !== 0o600),
        [],
        "never written while others could read it",
      );
      assert.equal(readFileSync(target, "utf8"), "my words");
      assert.ok(lstatSync(link).isSymbolicLink(), "the link stays a link");
    }
  });

test("a published file is flushed to disk before its rename, and a failed rename leaves no copy of the words", (t) => {
  const dir = tempDir("pi-decisions-publish-", t);
  /** @type {string[]} */
  const steps = [];
  const inode = (/** @type {import("node:fs").Stats} */ s) => String(s.ino);
  withFs(
    {
      fsyncSync: (real) => (/** @type {number} */ fd) => {
        steps.push(`flush ${inode(fstatSync(fd))}`);
        real(fd);
      },
      renameSync: (real) => (/** @type {string} */ from, /** @type {string} */ to) => {
        steps.push(`rename ${inode(statSync(from))}`);
        real(from, to);
      },
    },
    () => publish(join(dir, "whole.txt"), "my words"),
  );
  const file = inode(statSync(join(dir, "whole.txt")));
  assert.deepEqual(steps, [`flush ${file}`, `rename ${file}`]);
  // A folder in its place makes the rename fail.
  mkdirSync(join(dir, "taken.txt"));
  assert.throws(() => publish(join(dir, "taken.txt"), "my words"));
  assert.deepEqual(readdirSync(dir).sort(), ["taken.txt", "whole.txt"]);
});

test("when the copy of a failed publish cannot be removed either, the first error is the one reported", (t) => {
  const dir = tempDir("pi-decisions-publish-", t);
  const failing = (/** @type {string} */ message) => () => () => {
    throw new Error(message);
  };
  withFs({ renameSync: failing("the rename failed"), rmSync: failing("the cleanup failed") }, () =>
    assert.throws(() => publish(join(dir, "words.txt"), "my words"), /the rename failed/),
  );
});
