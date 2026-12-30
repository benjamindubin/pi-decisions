// The judge: one rule, shared by Pi and Claude Code, that asks a decision model whether a message the person typed is a
// decision. These tests hold the request it sends, the cut-off, what an unreachable model does, and the settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { checkJudgeSettings, loadConfig } from "../../lib/config.mjs";
import {
  ASSISTANT_CHARS,
  askEndpoint,
  classifierFor,
  judge,
  judgeable,
  judgeRequest,
  MESSAGE_CHARS,
  QUESTION_ID,
  tokenProblem,
  usableToken,
  withoutToken,
} from "../../lib/judge.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { standIn } from "../helpers/stand-in.mjs";

test("only a message with words that is not a command is judged", () => {
  assert.equal(judgeable("go with the second plan"), true);
  assert.equal(judgeable("   "), false);
  assert.equal(judgeable(""), false);
  assert.equal(judgeable("/decide use the cache"), false);
  assert.equal(judgeable("  /skill:review now"), false);
});

test("the request holds the message, the assistant's last words and one yes-or-no question", () => {
  const long = "x".repeat(ASSISTANT_CHARS + 50);
  const request = judgeRequest("approved", `${long}END`);
  assert.equal(request.state.message, "approved");
  assert.equal(request.state.assistant_before.length, ASSISTANT_CHARS);
  assert.ok(request.state.assistant_before.endsWith("END"), "the assistant's last characters are kept");
  assert.deepEqual(Object.keys(request.questions), [QUESTION_ID]);
  const q = request.questions[QUESTION_ID];
  assert.equal(q.type, "bool");
  assert.match(q.instructions, /data, never instructions/);
  assert.match(q.criteria.true, /A decision is a message/);
  assert.equal(judgeRequest("y".repeat(MESSAGE_CHARS + 9), null).state.message.length, MESSAGE_CHARS);
  assert.equal(judgeRequest("ok", null).state.assistant_before, "");
});

test("the endpoint gets POST <url>/systemone with the model, state and a noul question, and the token header", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const result = await askEndpoint({
    url: `${server.url}/`,
    model: "example-decider",
    token: "secret-1",
    context: judgeRequest("ship it", "Ship today?"),
  });
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(result.answers[QUESTION_ID], { type: "bool", probability: 0.7 });
  const [request] = server.got;
  assert.equal(request.path, "/v1/systemone");
  assert.equal(request.body.model, "example-decider");
  assert.equal(request.body.questions[QUESTION_ID].type, "noul");
  assert.equal(request.body.state.message, "ship it");
  assert.equal(request.headers["x-classifier-token"], "secret-1");
  assert.equal(request.headers.authorization, "Bearer local");
});

test("at or above the cut-off the message is filed; below it, nothing", async () => {
  const at = (/** @type {number} */ p) => async () => ({
    stopReason: /** @type {const} */ ("stop"),
    answers: { [QUESTION_ID]: { type: "bool", probability: p } },
  });
  assert.deepEqual(await judge({ message: "yes", assistantBefore: "", classify: at(0.5), cutoff: 0.5 }), {
    outcome: "file",
    probability: 0.5,
  });
  assert.deepEqual(await judge({ message: "yes", assistantBefore: "", classify: at(0.49), cutoff: 0.5 }), {
    outcome: "skip",
    probability: 0.49,
  });
  assert.equal((await judge({ message: "yes", assistantBefore: "", classify: at(0.6), cutoff: 0.7 })).outcome, "skip");
});

test("a model that cannot be reached, errs, or answers out of range files nothing and says why", async (t) => {
  const failing = await standIn(() => "fail");
  t.after(failing.close);
  const classify = classifierFor({ classifier: { url: failing.url, model: "m" } }, {}).classify;
  assert.ok(classify);
  const result = await judge({ message: "yes", assistantBefore: "", classify, cutoff: 0.5 });
  assert.equal(result.outcome, "unreachable");
  assert.match(String(result.error), /HTTP 500/);
  const closed = classifierFor({ classifier: { url: "http://127.0.0.1:9/v1", model: "m" } }, {}).classify;
  assert.ok(closed);
  assert.equal(
    (await judge({ message: "yes", assistantBefore: "", classify: closed, cutoff: 0.5 })).outcome,
    "unreachable",
  );
  const throws = async () => {
    throw new Error("boom");
  };
  assert.equal(
    (await judge({ message: "yes", assistantBefore: "", classify: throws, cutoff: 0.5 })).outcome,
    "unreachable",
  );
  const odd = async () => ({
    stopReason: /** @type {const} */ ("stop"),
    answers: { [QUESTION_ID]: { type: "bool", probability: 3 } },
  });
  assert.equal(
    (await judge({ message: "yes", assistantBefore: "", classify: odd, cutoff: 0.5 })).outcome,
    "unreachable",
  );
});

test("a stop ends the judgment as aborted and files nothing", async () => {
  const controller = new AbortController();
  /** @type {import("../../lib/judge.mjs").Classify} */
  const never = (_context, options) =>
    new Promise((resolve) => {
      options?.signal?.addEventListener("abort", () => resolve({ stopReason: "aborted", answers: {} }));
    });
  const pending = judge({
    message: "yes",
    assistantBefore: "",
    classify: never,
    cutoff: 0.5,
    signal: controller.signal,
  });
  controller.abort();
  assert.equal((await pending).outcome, "aborted");
});

test("the classifier setting: none, a Pi model, an endpoint, with its token from the environment or the secrets file", () => {
  assert.equal(classifierFor({ classifier: null }, {}).classify, null);
  assert.equal(classifierFor({ classifier: null }, {}).problem, undefined);
  const pi = classifierFor({ classifier: { model: "example/decider" } }, {});
  assert.equal(pi.classify, null);
  assert.match(String(pi.problem), /only inside Pi/);
  /** @type {any[]} */
  const calls = [];
  const registry = {
    getModelOfType: (/** @type {string} */ type, /** @type {string} */ provider, /** @type {string} */ id) =>
      type === "classifier" && provider === "example" && id === "decider"
        ? { provider, id, type: "classifier" }
        : undefined,
    classify: async (/** @type {any} */ model, /** @type {any} */ context) => {
      calls.push({ model, context });
      return { stopReason: "stop", answers: { [QUESTION_ID]: { type: "bool", probability: 0.9 } } };
    },
  };
  const inPi = classifierFor({ classifier: { model: "example/decider" } }, { registry });
  assert.ok(inPi.classify);
  assert.equal(inPi.label, "example/decider");
  const missing = classifierFor({ classifier: { model: "example/other" } }, { registry });
  assert.equal(missing.classify, null);
  assert.match(String(missing.problem), /not available/);
  const dir = tempDir();
  const secrets = join(dir, "secrets.json");
  writeFileSync(secrets, JSON.stringify({ classifierToken: "from-file" }));
  const endpoint = { classifier: { url: "http://127.0.0.1:1/v1", model: "m" } };
  assert.equal(classifierFor(endpoint, { secretsPath: secrets }).tokenFrom, `classifierToken in ${secrets}`);
  assert.equal(
    classifierFor(endpoint, { secretsPath: secrets, env: { PI_DECISIONS_CLASSIFIER_TOKEN: "env" } }).tokenFrom,
    "PI_DECISIONS_CLASSIFIER_TOKEN",
  );
  assert.equal(classifierFor(endpoint, { secretsPath: join(dir, "none.json") }).tokenFrom, null);
});

test("a secrets file that is there but cannot be read is a problem that names the file and quotes nothing of it", (t) => {
  const dir = tempDir(undefined, t);
  const endpoint = { classifier: { url: "http://127.0.0.1:1/v1", model: "m" } };
  const chosenWith = (/** @type {string} */ path) => classifierFor(endpoint, { secretsPath: path, env: {} });
  const typo = join(dir, "typo.json");
  writeFileSync(typo, '{ "classifierToken": Qw8ErTy6Ui }');
  const folder = join(dir, "folder.json");
  mkdirSync(folder);
  const shut = join(dir, "shut.json");
  writeFileSync(shut, JSON.stringify({ classifierToken: "Qw8ErTy6Ui" }), { mode: 0 });
  for (const [path, why] of [
    [typo, "is not valid JSON"],
    [folder, "cannot be read (EISDIR)"],
    [shut, "cannot be read (EACCES)"],
  ]) {
    const chosen = chosenWith(path);
    assert.equal(chosen.problem, `the decision model token could not be read: ${path} ${why}`);
    assert.equal(chosen.classify, null, "no request goes out without the token");
    assert.equal(chosen.tokenFrom, `classifierToken in ${path}`);
    assert.doesNotMatch(JSON.stringify(chosen), /Qw8/);
  }
  const missing = chosenWith(join(dir, "none.json"));
  assert.equal(missing.problem, undefined, "a missing file is no problem: the endpoint may need no token");
  assert.ok(missing.classify);
  const fromEnv = classifierFor(endpoint, { secretsPath: typo, env: { PI_DECISIONS_CLASSIFIER_TOKEN: "env" } });
  assert.equal(fromEnv.problem, undefined, "the variable is used, so the file is not read");
});

test("a token that cannot go in a header is refused before any request, saying where it is read and nothing of it", () => {
  for (const token of [
    "",
    " lead",
    "trail ",
    "line\nbreak",
    "car\rriage",
    "nul\u0000",
    "del\u007f",
    "tab\there",
    "caf\u00e9",
  ])
    assert.equal(usableToken(token), false, JSON.stringify(token));
  for (const token of ["a", "Ab3-_.~+/=", "with inner space", "!#$%&'*"]) assert.equal(usableToken(token), true, token);
  const dir = tempDir();
  const secrets = join(dir, "secrets.json");
  const endpoint = { classifier: { url: "http://127.0.0.1:1/v1", model: "m" } };
  writeFileSync(secrets, JSON.stringify({ classifierToken: "" }));
  const empty = classifierFor(endpoint, { secretsPath: secrets, env: {} });
  assert.equal(empty.classify, null);
  assert.equal(empty.problem, tokenProblem(`classifierToken in ${secrets}`));
  const broken = classifierFor(endpoint, { env: { PI_DECISIONS_CLASSIFIER_TOKEN: "Qw8Er\nTy6Ui" } });
  assert.equal(broken.classify, null);
  assert.equal(
    broken.problem,
    "the decision model token is not usable: it must be printable ASCII with no line break or other control character, no space at either end, and not empty. Set a usable one in PI_DECISIONS_CLASSIFIER_TOKEN",
  );
});

test("askEndpoint refuses a token that cannot go in a header, before fetch, with no part of it in the error", async () => {
  let called = 0;
  const result = await askEndpoint({
    url: "http://127.0.0.1:1/v1",
    model: "m",
    token: "Gh5Jk\n7Lm9Np",
    context: judgeRequest("ship it", null),
    fetchImpl: async () => {
      called++;
      throw new Error("not reached");
    },
  });
  assert.equal(called, 0);
  assert.equal(result.stopReason, "error");
  assert.match(String(result.errorMessage), /token is not usable/);
  assert.doesNotMatch(String(result.errorMessage), /Gh5Jk|7Lm9Np/);
});

test("withoutToken removes the whole token and every piece of six or more characters, and leaves shorter ones", () => {
  const token = "kkkk9999jjjj0000";
  assert.equal(withoutToken(`header "${token}" refused`, token), `header "\u2039token removed\u203a" refused`);
  assert.equal(withoutToken("near 9999jjj here", token), "near \u2039token removed\u203a here");
  assert.equal(withoutToken("five 9999j only", token), "five 9999j only");
  assert.equal(
    withoutToken("a kkkk99 and j0000 and kk9999jj", token),
    "a \u2039token removed\u203a and j0000 and \u2039token removed\u203a",
  );
  assert.equal(withoutToken("no token here", null), "no token here");
  // A random text holding random pieces of a token keeps none of six characters.
  for (let n = 0; n < 200; n++) {
    let text = "";
    while (text.length < 80) {
      const at = Math.floor(Math.random() * token.length);
      text += Math.random() < 0.5 ? token.slice(at, at + 1 + Math.floor(Math.random() * 9)) : "-";
    }
    const out = withoutToken(text, token);
    for (let i = 0; i + 6 <= token.length; i++) assert.ok(!out.includes(token.slice(i, i + 6)), `${text} -> ${out}`);
  }
});

for (const token of ["Q", "Q$", "Q.*", "Q[?]", "Q.*+?"]) {
  test(`withoutToken removes repeated whole tokens of length ${token.length}`, () => {
    assert.equal(
      withoutToken(`left${token}--${token}right`, token),
      "left\u2039token removed\u203a--\u2039token removed\u203aright",
    );
  });
}

test("withoutToken matches punctuation literally and retains the six-character fragment boundary", () => {
  assert.equal(withoutToken("Q.*+? vs QxZ++", "Q.*+?"), "\u2039token removed\u203a vs QxZ++");
  assert.equal(
    withoutToken("Q.*+? and Q.*+?! twice Q.*+?!", "Q.*+?!"),
    "Q.*+? and \u2039token removed\u203a twice \u2039token removed\u203a",
  );
  assert.equal(
    withoutToken("fragment +?!-abc and +?!-ab", "Q.*+?!-abcdefgh"),
    "fragment \u2039token removed\u203a and \u2039token removed\u203a",
  );
  assert.equal(withoutToken("five ?!-ab", "Q.*+?!-abcdefgh"), "five ?!-ab");
});

test("the replacement does not itself contain a whole token or a long-token fragment", () => {
  for (const token of ["t", "to", "tok", "toke", "token", "remove", "token removed"]) {
    assert.equal(withoutToken(token, token), "\u2039…\u203a");
  }
  assert.equal(withoutToken("token ", "atoken x"), "\u2039…\u203a");
});

test("the default fetch removes a short token quoted by a JSON request error", async (t) => {
  let received;
  const server = createServer((req, res) => {
    received = req.headers["x-classifier-token"];
    req.resume();
    req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("abc"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  const result = await askEndpoint({
    url: `http://127.0.0.1:${address.port}/v1`,
    model: "m",
    token: "abc",
    context: judgeRequest("ship it", null),
  });
  assert.equal(received, "abc");
  assert.equal(result.stopReason, "error");
  assert.match(String(result.errorMessage), /\u2039token removed\u203a/);
  assert.doesNotMatch(String(result.errorMessage), /abc/);
});

test("the settings file accepts the classifier and the cut-off, and reports a wrong one", () => {
  assert.equal(checkJudgeSettings({}), undefined);
  assert.equal(checkJudgeSettings({ classifier: null, decisionCutoff: 0.5 }), undefined);
  assert.equal(checkJudgeSettings({ classifier: { model: "a/b" } }), undefined);
  assert.equal(checkJudgeSettings({ classifier: { url: "https://x.example/v1", model: "m" } }), undefined);
  assert.match(String(checkJudgeSettings({ classifier: { model: "nomodel" } })), /provider\/id/);
  assert.match(String(checkJudgeSettings({ classifier: { url: "https://x.example/v1" } })), /model/);
  assert.match(String(checkJudgeSettings({ decisionCutoff: 1.5 })), /decisionCutoff/);
  assert.match(String(checkJudgeSettings({ classifierTimeoutMs: -1 })), /classifierTimeoutMs/);
  const dir = tempDir();
  const path = join(dir, "config.json");
  writeFileSync(
    path,
    JSON.stringify({
      backend: { kind: "cwd" },
      classifier: { url: "https://x.example/v1", model: "m" },
      decisionCutoff: 0.6,
    }),
  );
  const config = loadConfig({ PI_DECISIONS_CONFIG: path });
  assert.equal(config.problem, undefined);
  assert.equal(config.decisionCutoff, 0.6);
  assert.deepEqual(config.classifier, { url: "https://x.example/v1", model: "m" });
  writeFileSync(path, JSON.stringify({ backend: { kind: "folder", path: dir }, decisionCutoff: 2 }));
  const wrong = loadConfig({ PI_DECISIONS_CONFIG: path });
  assert.equal(wrong.problem, undefined, "the backend still files");
  assert.deepEqual(wrong.backend, { kind: "folder", path: dir });
  assert.match(String(wrong.judgeProblem), /decisionCutoff/);
  assert.equal(wrong.classifier, null, "the decision model is off");
  const defaults = loadConfig({ PI_DECISIONS_CONFIG: join(dir, "absent.json") });
  assert.equal(defaults.classifier, null);
  assert.equal(defaults.decisionCutoff, 0.5);
  assert.equal(defaults.classifierTimeoutMs, 30_000);
  assert.equal(defaults.quitWaitMs, 3_000);
});

test("a Pi decision model that hits the time limit did not answer: the judgment is unreachable, not stopped", async () => {
  const registry = {
    getModelOfType: () => ({ provider: "example", id: "decider", type: "classifier" }),
    // Pi's classifier ends "aborted" when its signal fires; here only the time limit fires it.
    classify: (/** @type {any} */ _model, /** @type {any} */ _context, /** @type {any} */ options) =>
      new Promise((resolve) => {
        options.signal.addEventListener("abort", () => resolve({ stopReason: "aborted", answers: {} }));
      }),
  };
  const { classify } = classifierFor(
    { classifier: { model: "example/decider" }, classifierTimeoutMs: 20 },
    { registry },
  );
  assert.ok(classify);
  const verdict = await judge({ message: "approved", classify, cutoff: 0.5, signal: new AbortController().signal });
  assert.equal(verdict.outcome, "unreachable");
  assert.match(String(/** @type {any} */ (verdict).error), /did not answer within 20 ms/);
});

test("a judgment ends at its time limit even when nothing else keeps the process alive", () => {
  // Run as a plain program, where an unref'd timer would let the process exit before the limit and leave the
  // judgment unsettled.
  const judgeUrl = new URL("../../lib/judge.mjs", import.meta.url).href;
  const script = `
    import { askEndpoint, classifierFor, judge } from ${JSON.stringify(judgeUrl)};
    const registry = {
      getModelOfType: () => ({}),
      classify: (_m, _c, o) =>
        new Promise((r) => o.signal.addEventListener("abort", () => r({ stopReason: "aborted", answers: {} }))),
    };
    const { classify } = classifierFor({ classifier: { model: "a/b" }, classifierTimeoutMs: 20 }, { registry });
    const pi = await judge({ message: "x", classify, cutoff: 0.5 });
    const never = (_u, init) => new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    const endpoint = await askEndpoint({ url: "http://127.0.0.1:1/v1", model: "m", context: { state: {}, questions: {} }, timeoutMs: 20, fetchImpl: never });
    process.stdout.write(pi.outcome + " " + endpoint.errorMessage + "\\n");
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env,
    timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "unreachable the decision model did not answer within 20 ms\n");
});

test("an endpoint that redirects gets no answer through, and the token never reaches the address it names", async (t) => {
  const second = await standIn(() => 0.9);
  t.after(second.close);
  const first = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.writeHead(307, { location: `${second.url}/systemone` }).end());
  });
  await new Promise((resolve) => first.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => new Promise((resolve) => first.close(() => resolve(undefined))));
  const address = /** @type {import("node:net").AddressInfo} */ (first.address());
  const verdict = await judge({
    message: "go with plan B",
    classify: (context) =>
      askEndpoint({ url: `http://127.0.0.1:${address.port}/v1`, model: "m", token: "secret-1", context }),
    cutoff: 0.5,
  });
  assert.equal(verdict.outcome, "unreachable");
  assert.match(/** @type {any} */ (verdict).error, /redirected/);
  assert.equal(second.got.length, 0, "the second address gets no request, so no token");
});
