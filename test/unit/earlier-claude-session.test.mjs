// After an update from version 1.0.0, in Claude Code: the settings can still name its decision model, the session's
// state folder can still hold what that model filed and what could not be saved, and Claude Code goes on running the
// two hook commands that version's setup registered. The hook runs as Claude Code runs it, as a process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { earlierClaudeState, earlierSetup } from "../helpers/earlier-version.mjs";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";
import { REPO } from "../helpers/setup-run.mjs";

const HOOK = `'${process.execPath}' '${join(REPO, "lib", "claude-hook.mjs")}'`;
const CLASSIFIER = { url: "http://127.0.0.1:9/v1", model: "example-decider" };

/**
 * A folder with settings, and the environment that points the hook at it.
 * @param {import("node:test").TestContext} t
 * @param {any} [settings]
 */
function home(t, settings = {}) {
  const dir = tempDir("pi-decisions-earlier-", t);
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: join(dir, "records") }, ...settings }));
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  return { dir, config, env, state: join(dir, "state", "pi-decisions", "claude-code", "s-1") };
}

/**
 * Runs a hook command through a shell, as Claude Code does, and returns what it printed, or null for nothing.
 * @param {import("node:test").TestContext} t
 * @param {string} command
 * @param {any} event
 * @param {NodeJS.ProcessEnv} env
 */
async function run(t, command, event, env) {
  const child = spawn("/bin/sh", ["-c", command], { env, stdio: ["pipe", "pipe", "pipe"], signal: t.signal });
  untilExit(t, child);
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  child.stderr.on("data", (c) => {
    err += c;
  });
  child.stdin.end(JSON.stringify(event));
  assert.equal(await new Promise((r) => child.on("close", r)), 0, err);
  assert.equal(err, "");
  return out ? JSON.parse(out) : null;
}

let prompts = 0;
/** The event Claude Code sends for a prompt. @param {{ dir: string }} h @param {string} prompt */
const event = (h, prompt) => ({
  session_id: "s-1",
  transcript_path: join(h.dir, "session.jsonl"),
  cwd: h.dir,
  prompt_id: `new-${++prompts}`,
  hook_event_name: "UserPromptSubmit",
  prompt,
});
const STOP = { session_id: "s-1", hook_event_name: "Stop" };

/** Submits a prompt. @param {import("node:test").TestContext} t @param {any} h @param {string} prompt */
const submit = (t, h, prompt) => run(t, `${HOOK} user-prompt-submit`, event(h, prompt), h.env);

for (const { name, old } of [
  { name: "an endpoint", old: { classifier: CLASSIFIER, decisionCutoff: 0.4, classifierTimeoutMs: 1000 } },
  { name: "a model in Pi", old: { classifier: { model: "example/decider" } } },
  { name: "values that were never valid", old: { classifier: 7, decisionCutoff: 2, classifierTimeoutMs: "soon" } },
])
  test(`settings that still name a decision model as ${name} load, and the person is told once that nothing is judged`, async (t) => {
    const h = home(t, old);
    const before = readFileSync(h.config, "utf8");
    assert.match((await submit(t, h, "/decide keep the cache")).reason, /^Filed as dec-/, "saving works");
    const first = await submit(t, h, "go with plan B");
    assert.equal(
      first.systemMessage,
      `pi-decisions: the messages you type are no longer judged, so none is filed on its own. /decide saves a decision. To stop this notice, delete classifier from ${h.config}.`,
    );
    assert.doesNotMatch(first.hookSpecificOutput.additionalContext, /judged/, "the agent is not told");
    assert.equal(await submit(t, h, "drop the logs"), null, "told once per session");
    assert.equal(await run(t, `${HOOK} stop`, STOP, h.env), null);
    assert.equal(existsSync(join(h.state, "judge")), false, "no prompt is kept for a judge");
    assert.equal(readdirSync(join(h.dir, "records")).filter((n) => n.endsWith(".md")).length, 1);
    assert.equal(readFileSync(h.config, "utf8"), before, "the settings file is left as it is");
  });

test("a null decision model gives no notice, whatever its other settings hold", async (t) => {
  const h = home(t, { classifier: null, decisionCutoff: 2, classifierTimeoutMs: -1 });
  assert.equal(await submit(t, h, "go with plan B"), null);
});

test("/decisions lists the records of a session with judged messages, without the one moved aside", async (t) => {
  const h = home(t);
  earlierClaudeState(h.dir);
  const { reason } = await submit(t, h, "/decisions");
  const lines = reason.split("\n");
  assert.equal(lines.length, 3, reason);
  assert.match(lines[0], /^dec-aaaaacabcdef {2}-> {2}\/.*\/records\/.*-go-with-plan-b-dec-aaaaacabcdef\.md$/);
  assert.match(lines[1], /^dec-aaaabbabcdef {2}-> {2}\/.*\/records\/.*-keep-the-cache-dec-aaaabbabcdef\.md$/);
  assert.match(lines[2], /^dec-aaaaaaabcdef {2}-> {2}not filed: /);
});

test("/decisions retry files a judged record version 1.0.0 kept, with its id and bytes, and the agent is told nothing", async (t) => {
  const h = home(t);
  earlierClaudeState(h.dir);
  const kept = join(h.state, "unfiled", "dec-aaaaaaabcdef.json");
  const { sent } = JSON.parse(readFileSync(kept, "utf8"));
  const path = join(h.dir, "records", sent.fileName);
  assert.equal((await submit(t, h, "/decisions retry")).reason, `${sent.id} filed: ${path}.`);
  assert.equal(readFileSync(path, "utf8"), sent.markdown);
  assert.equal(existsSync(kept), false, "the kept copy is dropped");
  const { reason } = await submit(t, h, "/decisions");
  assert.ok(reason.endsWith(`${sent.id}  ->  ${path}`), reason);
  assert.equal((await submit(t, h, "carry on"))?.hookSpecificOutput, undefined);
});

test("both hook commands version 1.0.0's setup registered go on working", async (t) => {
  const h = home(t);
  mkdirSync(join(h.dir, "bin"));
  symlinkSync(process.execPath, join(h.dir, "bin", "node"));
  const { hooks } = JSON.parse(earlierSetup(h.dir, REPO)[".claude/settings.json"]);
  const [onPrompt, onStop] = ["UserPromptSubmit", "Stop"].map((name) => hooks[name][0].hooks[0].command);
  assert.match(onPrompt, /user-prompt-submit/);
  assert.match((await run(t, onPrompt, event(h, "/decide keep the cache"), h.env)).reason, /^Filed as dec-/);
  assert.match(
    (await run(t, onPrompt, event(h, "carry on"), h.env)).hookSpecificOutput.additionalContext,
    /keep the cache/,
  );
  assert.equal(await run(t, onStop, STOP, h.env), null);
  // The two notices version 1.0.0 left waiting for the person.
  earlierClaudeState(h.dir);
  assert.equal(readdirSync(join(h.state, "notices")).length, 2);
  assert.match((await run(t, onStop, STOP, h.env)).systemMessage, /it was not filed after retrying/);
  assert.equal(await run(t, onStop, STOP, h.env), null, "shown once");
});

test("a notice version 1.0.0 left waiting is shown as an earlier one, without the actions that are gone", async (t) => {
  const h = home(t);
  earlierClaudeState(h.dir);
  const filed = "the decision model filed your message as a decision (0.91): x.md.";
  writeFileSync(
    join(h.state, "notices", "001798657349999-1-abcdef.txt"),
    `pi-decisions: ${filed} /decisions remove N moves it aside.`,
  );
  const shown = (await submit(t, h, "carry on")).systemMessage;
  assert.ok(shown.includes(`Earlier notice from pi-decisions 1.0.0: ${filed} Check /decisions`), shown);
  assert.doesNotMatch(shown, /remove N/);
  // Its other notice is about a record still kept, which this command saves.
  assert.match(shown, /it was not filed after retrying: .* Run \/decisions retry to file again\./);
});
