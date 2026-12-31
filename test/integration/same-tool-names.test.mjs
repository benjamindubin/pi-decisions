// Pi does not start when two extensions add a tool of the same name while it loads them. These tests start real Pi
// beside another package that has a tool of the same name as one of ours.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import decisions, { cameFrom } from "../../extensions/decisions.ts";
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
