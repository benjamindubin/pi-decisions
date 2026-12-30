// The decision model endpoint's token never appears in anything the package writes, shows or returns. A token that
// cannot go in a header is refused before any request, and every error from the request path has the token removed,
// whole and in any piece of six or more characters. Each case runs through both ends, Pi in a stand-in and the Claude
// Code hook as Claude Code runs it, with a stand-in fetch whose error quotes the token. The tokens are made up, and
// share no six characters with the package's own words or the folder names, so a match is the token.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifierFor, judge } from "../../lib/judge.mjs";
import { installEchoFetch } from "../helpers/echo-fetch.mjs";
import { tempDir, until, untilExit } from "../helpers/fixtures.mjs";
import { instance, session } from "../helpers/pi-session.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOOK = join(repo, "lib", "claude-hook.mjs");
const ECHO = pathToFileURL(join(repo, "test", "helpers", "echo-fetch.mjs")).href;
/** No request reaches this address: the stand-in fetch fails every call, and a refused token sends none. */
const URL_NOWHERE = "http://127.0.0.1:9/v1";

/**
 * @typedef {{ name: string, token: string, echo: "whole" | "part", notice: RegExp, sent: boolean }} Case
 * `sent`: whether the token reaches fetch at all.
 */
/** @type {Case[]} */
const CASES = [
  {
    name: "a token with a line break in it",
    token: "zzzz1111\nyyyy2222xxxx",
    echo: "whole",
    notice: /token is not usable/,
    sent: false,
  },
  {
    name: "a token with a control character in it",
    token: "wwww3333\u0001vvvv4444uuuu",
    echo: "whole",
    notice: /token is not usable/,
    sent: false,
  },
  {
    name: "a token an error quotes whole",
    token: "ssss5555rrrr6666qqqq",
    echo: "whole",
    notice: /could not be reached/,
    sent: true,
  },
  {
    name: "a short token an error quotes whole",
    token: "Q$!",
    echo: "whole",
    notice: /could not be reached/,
    sent: true,
  },
  {
    name: "a token an error quotes in part",
    token: "pppp7777oooo8888nnnn",
    echo: "part",
    notice: /could not be reached/,
    sent: true,
  },
];

/**
 * Every piece of `token` six characters long that `text` holds, or the whole token when it is shorter.
 * @param {string} text
 * @param {string} token
 */
function pieces(text, token) {
  const found = [];
  const length = Math.min(6, token.length);
  for (let i = 0; i + length <= token.length; i++)
    if (text.includes(token.slice(i, i + length))) found.push(token.slice(i, i + length));
  return found;
}

/**
 * Fails naming the place when `text` holds the whole token or a six-character piece of it.
 * @param {string} where
 * @param {string} text
 * @param {string} token
 */
function holdsNoToken(where, text, token) {
  assert.deepEqual(pieces(text, token), [], `${where} holds the token: ${JSON.stringify(text)}`);
}

/**
 * The text of every file under a folder, each with its path.
 * @param {string} dir
 * @returns {[string, string][]}
 */
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => [path, readFileSync(path, "utf8")]);
}

for (const c of CASES) {
  test(`the judgment returned: ${c.name}`, async (t) => {
    const dir = tempDir("pi-decisions-token-", t);
    const secrets = join(dir, "secrets.json");
    writeFileSync(secrets, JSON.stringify({ classifierToken: c.token }));
    const fake = installEchoFetch(c.echo);
    t.after(fake.restore);
    const chosen = classifierFor({ classifier: { url: URL_NOWHERE, model: "m" } }, { env: {}, secretsPath: secrets });
    holdsNoToken("the classifier's problem", String(chosen.problem ?? ""), c.token);
    holdsNoToken("what classifierFor returns", JSON.stringify(chosen), c.token);
    const verdict = chosen.classify
      ? await judge({ message: "go with plan B", classify: chosen.classify, cutoff: 0.5 })
      : { outcome: "off", problem: chosen.problem };
    holdsNoToken("the judgment", JSON.stringify(verdict), c.token);
    assert.match(JSON.stringify(verdict), c.sent ? /unreachable/ : /token is not usable/);
    assert.equal(fake.calls.length, c.sent ? 1 : 0, "a token that is not usable reaches no request");
  });

  test(`Pi: ${c.name}`, async (t) => {
    const s = session();
    const config = join(s.cwd, "config.json");
    writeFileSync(
      config,
      JSON.stringify({ backend: { kind: "cwd" }, classifier: { url: URL_NOWHERE, model: "example-decider" } }),
    );
    writeFileSync(join(s.cwd, "secrets.json"), JSON.stringify({ classifierToken: c.token }));
    process.env.PI_DECISIONS_CONFIG = config;
    const fake = installEchoFetch(c.echo);
    t.after(fake.restore);
    const f = instance(s);
    f.emit("input", { source: "interactive", text: "go with plan B" });
    await until(
      () => f.notes.some((n) => c.notice.test(n)),
      () => `the notice, among: ${f.notes.join(" | ")}`,
    );
    if (c.sent) await until(() => fake.calls.length === 1, "the request");
    holdsNoToken("the notices", f.notes.join("\n"), c.token);
    holdsNoToken("the session entries", JSON.stringify(s.entries), c.token);
    holdsNoToken(
      "what the agent is sent",
      JSON.stringify([...f.messages, ...f.userMessages.map((m) => m.content)]),
      c.token,
    );
    for (const [path, text] of filesUnder(s.cwd).filter(([path]) => !path.endsWith("secrets.json")))
      holdsNoToken(path, text, c.token);
    assert.equal(fake.calls.length, c.sent ? 1 : 0, "a token that is not usable reaches no request");
  });

  test(`Claude Code: ${c.name}`, async (t) => {
    const dir = tempDir("pi-decisions-token-", t);
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        backend: { kind: "folder", path: join(dir, "records") },
        classifier: { url: URL_NOWHERE, model: "example-decider" },
      }),
    );
    writeFileSync(join(dir, "secrets.json"), JSON.stringify({ classifierToken: c.token }));
    const state = join(dir, "state");
    /** @type {Record<string, string | undefined>} */
    const env = {
      ...process.env,
      PI_DECISIONS_CONFIG: config,
      XDG_STATE_HOME: state,
      PI_DECISIONS_TEST_ECHO: c.echo,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${ECHO}`.trim(),
    };
    delete env.PI_DECISIONS_CLASSIFIER_TOKEN;
    /** Every byte the hook wrote to stdout and stderr. */
    let output = "";
    /** @param {string} action @param {any} event */
    const hook = async (action, event) => {
      const child = spawn(process.execPath, [HOOK, action], { env, stdio: ["pipe", "pipe", "pipe"] });
      untilExit(t, child);
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      child.stdin.end(JSON.stringify(event));
      await new Promise((r) => child.on("close", r));
      output += out;
      return out ? JSON.parse(out) : null;
    };
    const transcript = join(dir, "session.jsonl");
    const event = {
      session_id: "s-token",
      transcript_path: transcript,
      cwd: dir,
      prompt_id: "p-1",
      prompt: "go with plan B",
    };
    const submitted = await hook("user-prompt-submit", event);
    writeFileSync(
      transcript,
      `${JSON.stringify({ type: "user", uuid: "u-1", promptId: "p-1", origin: { kind: "human" }, message: { role: "user", content: "go with plan B" } })}\n`,
    );
    const folder = join(state, "pi-decisions", "claude-code", "s-token");
    const notices = join(folder, "notices");
    const waiting = () => (existsSync(notices) ? readdirSync(notices).filter((n) => n.endsWith(".txt")) : []);
    // A token that is not usable is told with the prompt itself; the judge's notice comes with the Stop event after it.
    const told = [String(submitted?.systemMessage ?? "")];
    if (!c.notice.test(told[0])) {
      await until(() => waiting().length > 0, "the notice");
      told.push(String((await hook("stop", { session_id: "s-token" }))?.systemMessage ?? ""));
    }
    assert.ok(
      told.some((text) => c.notice.test(text)),
      told.join(" | "),
    );
    holdsNoToken("the hook's stdout and stderr", output, c.token);
    for (const [path, text] of filesUnder(state)) holdsNoToken(path, text, c.token);
    for (const [path, text] of filesUnder(join(dir, "records"))) holdsNoToken(path, text, c.token);
  });
}
