// Pi does not start when two extensions add a tool of the same name while it loads them. These tests start real Pi
// beside another package that has a tool of the same name as one of ours.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import decisions, { cameFrom } from "../../extensions/decisions.ts";
import { fakeModelsJson, fakePiSettings } from "../helpers/fake-model.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

/** @typedef {import("@earendil-works/pi-coding-agent").ExtensionAPI} Pi */

const OURS = ["decision_ask", "decision_close", "decision_interpret"];
const OTHER = "Someone else's tool.";

/** @type {(pi: Pi, names: string[]) => void} */
const add = (pi, names) => {
  for (const name of names)
    pi.registerTool({
      name,
      label: name,
      description: OTHER,
      parameters: Type.Object({}),
      execute: async () => ({ content: [], details: {} }),
    });
};
/** Another package that adds its tools while Pi loads it. @type {(names: string[]) => (pi: Pi) => void} */
const loading = (names) => (pi) => add(pi, names);
/** Another package that adds its tools when the session starts. @type {(names: string[]) => (pi: Pi) => void} */
const starting = (names) => (pi) => pi.on("session_start", () => add(pi, names));

/** Starts Pi with these extensions: our tools and the other package's in it, and the notices the person sees. */
async function start(/** @type {import("node:test").TestContext} */ t, /** @type {((pi: Pi) => void)[]} */ extensions) {
  const cwd = tempDir(undefined, t);
  const agentDir = tempDir(undefined, t);
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    extensionFactories: extensions,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    sessionManager: SessionManager.inMemory(),
  });
  t.after(() => session.dispose());
  /** @type {string[]} */
  const told = [];
  const uiContext = /** @type {any} */ ({ notify: (/** @type {string} */ text) => told.push(text) });
  await session.bindExtensions({ uiContext });
  const tools = session.agent.state.tools.filter(({ name }) => OURS.includes(name));
  const from = (/** @type {boolean} */ other) =>
    tools
      .filter((tool) => (tool.description === OTHER) === other)
      .map(({ name }) => name)
      .sort();
  return { errors: resourceLoader.getExtensions().errors, ours: from(false), others: from(true), told };
}

for (const names of [...OURS.map((name) => [name]), OURS])
  for (const [when, extensions] of /** @type {[string, ((pi: Pi) => void)[]][]} */ ([
    ["loaded before ours", [loading(names), decisions]],
    ["loaded after ours", [decisions, loading(names)]],
    ["added before ours at the start of the session", [starting(names), decisions]],
  ]))
    test(`beside another package's ${names.join(", ")}, ${when}, Pi starts and one notice says what is off`, async (t) => {
      const { errors, ours, others, told } = await start(t, extensions);
      assert.deepEqual(errors, []);
      assert.deepEqual(others, names);
      assert.deepEqual(
        ours,
        OURS.filter((name) => !names.includes(name)),
      );
      assert.equal(told.length, 1);
      assert.match(told[0], /^pi-decisions: /);
      for (const name of OURS) assert.equal(told[0].includes(name), names.includes(name), told[0]);
    });

test("alone, or beside other names, the three tools are there and nothing is said", async (t) => {
  for (const extensions of [[decisions], [loading(["ask_question"]), decisions]]) {
    const { errors, ours, told } = await start(t, extensions);
    assert.deepEqual({ errors, ours, told }, { errors: [], ours: OURS, told: [] });
  }
});

test("the notice names an npm package as Pi lists it, and never shows a password from a package's address", () => {
  const path = "/somewhere/tools/index.ts";
  for (const [source, shown] of [
    ["npm:other-tools", "npm:other-tools"],
    ["npm:@team/tools@1.2.3", "npm:@team/tools@1.2.3"],
    ["git:https://user:example-password@example.org/team/tools.git", path],
    ["npm:tools@git+https://user:example-password@example.org/team/tools.git", path],
  ])
    assert.equal(cameFrom({ source, path }), shown);
});

/**
 * A folder with a stand-in model, and a function that opens its session in a new Pi. Each opened session can take a
 * prompt, which writes the tools that are on into the session's file.
 */
function resumable(/** @type {import("node:test").TestContext} */ t) {
  const answer = `data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(answer, { headers: { "content-type": "text/event-stream" } }),
  );
  const cwd = tempDir(undefined, t);
  const agentDir = tempDir(undefined, t);
  writeFileSync(join(agentDir, "models.json"), JSON.stringify(fakeModelsJson("http://127.0.0.1:1/v1")));
  /** @type {string | undefined} */
  let file;
  return async (
    /** @type {{tools?: string[], noTools?: "builtin", excludeTools?: string[]}} */ how = {},
    /** @type {((pi: Pi) => void)[]} */ extensions = [decisions],
  ) => {
    const settingsManager = SettingsManager.inMemory(fakePiSettings());
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      extensionFactories: extensions,
    });
    await resourceLoader.reload();
    const sessionManager = file ? SessionManager.open(file) : SessionManager.create(cwd, join(agentDir, "sessions"));
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      resourceLoader,
      sessionManager,
      ...how,
    });
    t.after(() => session.dispose());
    // Pi starts the session of a reload only when an interface is there.
    await session.bindExtensions({ uiContext: /** @type {any} */ ({ notify: () => {} }) });
    file = sessionManager.getSessionFile();
    return {
      session,
      on: () =>
        session
          .getActiveToolNames()
          .filter((name) => OURS.includes(name))
          .sort(),
    };
  };
}

test("a tool that the person switched off stays off when the session is resumed or reloaded", async (t) => {
  const open = resumable(t);
  const first = await open();
  await first.session.prompt("Begin.");
  first.session.setActiveToolsByName(first.session.getActiveToolNames().filter((name) => name !== "decision_ask"));
  await first.session.prompt("Go on.");
  const rest = ["decision_close", "decision_interpret"];
  assert.deepEqual(first.on(), rest);
  const again = await open();
  assert.deepEqual(again.on(), rest, "resumed");
  await again.session.reload();
  assert.deepEqual(again.on(), rest, "reloaded");
});

test("tools that were on stay on when the session is resumed or reloaded, unless --tools takes one away", async (t) => {
  const open = resumable(t);
  const first = await open();
  await first.session.prompt("Begin.");
  await first.session.reload();
  assert.deepEqual(first.on(), OURS, "reloaded");
  assert.deepEqual((await open()).on(), OURS, "resumed");
  assert.deepEqual(
    (await open({ tools: ["-decision_ask"] })).on(),
    ["decision_close", "decision_interpret"],
    "taken away",
  );
});

test("a session that began without this package gets its tools", async (t) => {
  const open = resumable(t);
  const first = await open({}, []);
  await first.session.prompt("Begin.");
  assert.deepEqual((await open()).on(), OURS);
  assert.deepEqual((await open()).on(), OURS, "opened again without a request in between");
});

/** A tool that Pi loads the normal way. In every way to start Pi, ours has to be on or off exactly like this one. */
const TWIN = "twin";

/** @type {Record<string, {tools?: string[], noTools?: "builtin", excludeTools?: string[]}>} */
const WAYS = {
  "as usual": {},
  "both taken away": { tools: ["-decision_ask", `-${TWIN}`] },
  "only these tools": { tools: ["read", "decision_ask", TWIN] },
  "both excluded": { excludeTools: ["decision_ask", TWIN] },
  "no built-in tools": { noTools: "builtin" },
  "no built-in tools, and both named": { noTools: "builtin", tools: ["+decision_ask", `+${TWIN}`] },
  "no built-in tools but one": { noTools: "builtin", tools: ["+read"] },
};

for (const cli of [true, false])
  test(`a resumed tool is on or off like one that Pi loads normally, ${cli ? "in Pi itself" : "in a program that embeds Pi"}`, async (t) => {
    const argv = [...process.argv];
    t.after(() => (process.argv = argv));
    /** @type {string[]} */
    const other = [];
    for (const [began, first] of Object.entries(WAYS).filter(
      ([, how]) => !how.excludeTools && !how.tools?.includes(`-${TWIN}`),
    ))
      for (const off of [false, true])
        for (const [resumed, again] of Object.entries(WAYS)) {
          const open = resumable(t);
          const start = async (/** @type {typeof first} */ how) => {
            process.argv = cli
              ? [
                  ...argv,
                  ...(how.noTools ? ["--no-builtin-tools"] : []),
                  ...(how.tools ? ["--tools", how.tools.join(",")] : []),
                ]
              : argv;
            const { session } = await open(how, [loading([TWIN]), decisions]);
            const both = () => {
              const names = session.getActiveToolNames();
              return { ours: names.includes("decision_ask"), twin: names.includes(TWIN) };
            };
            return { session, both };
          };
          const one = await start(first);
          await one.session.prompt("Begin.");
          if (off) {
            one.session.setActiveToolsByName(
              one.session.getActiveToolNames().filter((name) => !["decision_ask", TWIN].includes(name)),
            );
            await one.session.prompt("Go on.");
          }
          const two = await start(again);
          const at = `${began} -> ${off ? "off -> " : ""}${resumed}`;
          const { ours, twin } = two.both();
          // A program that embeds Pi can leave out the built-in tools without a flag that we could read. A tool that was
          // off stays off there.
          const wanted = off && !cli && again.noTools ? false : twin;
          if (ours !== wanted) other.push(`${at}: ours ${ours ? "on" : "off"}`);
          await two.session.reload();
          // A reload changes nothing here. Pi turns a normally loaded tool on again, also one that was off.
          if (two.both().ours !== ours) other.push(`${at}, reloaded: ours ${ours ? "off" : "on"}`);
        }
    // These cases differ from Pi in such a program, because an extension is not told how it was started.
    const embedded = [
      "as usual -> no built-in tools but one: ours off",
      "only these tools -> no built-in tools but one: ours off",
      "no built-in tools -> both taken away: ours on",
      "no built-in tools, and both named -> both taken away: ours on",
      "no built-in tools but one -> no built-in tools but one: ours off",
    ];
    assert.deepEqual(other, cli ? [] : embedded);
  });

test("a tool that was switched off before the first request stays off when the session is reloaded or resumed", async (t) => {
  const open = resumable(t);
  const first = await open();
  const rest = ["decision_close", "decision_interpret"];
  first.session.setActiveToolsByName(first.session.getActiveToolNames().filter((name) => name !== "decision_ask"));
  await first.session.reload();
  assert.deepEqual(first.on(), rest, "reloaded");
  await first.session.prompt("Begin.");
  assert.deepEqual((await open()).on(), rest, "resumed");
});

test("words of a message are not read as Pi's options", async (t) => {
  const { argv } = process;
  t.after(() => (process.argv = argv));
  const open = resumable(t);
  const first = await open();
  await first.session.prompt("Begin.");
  first.session.setActiveToolsByName(first.session.getActiveToolNames().filter((name) => name !== "decision_ask"));
  await first.session.prompt("Go on.");
  process.argv = [...argv, "-c", "--", "--no-builtin-tools"];
  assert.deepEqual((await open()).on(), ["decision_close", "decision_interpret"]);
});
