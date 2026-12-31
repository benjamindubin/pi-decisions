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
import decisions from "../../extensions/decisions.ts";
import { fakeModelsJson, fakePiSettings } from "../helpers/fake-model.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

test("the model can ask a question when a finder hides every callable tool", async (t) => {
  const cwd = tempDir(undefined, t);
  const agentDir = tempDir(undefined, t);
  writeFileSync(join(agentDir, "models.json"), JSON.stringify(fakeModelsJson("http://127.0.0.1:1/v1")));
  const settingsManager = SettingsManager.inMemory(fakePiSettings());
  /** @type {{ tools: { function: { name: string } }[] } | undefined} */
  let request;
  /** @type {typeof fetch} */
  const fetchModel = async (_url, options) => {
    request = JSON.parse(String(options?.body));
    return new Response(
      'data: {"id":"test","choices":[{"index":0,"delta":{"content":"Ready."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      {
        headers: { "content-type": "text/event-stream" },
      },
    );
  };
  t.mock.method(globalThis, "fetch", fetchModel);
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    extensionFactories: [
      decisions,
      (pi) => {
        pi.registerTool({
          name: "find_tools",
          label: "Find tools",
          description: "Find tools that other tools can call.",
          parameters: Type.Object({}),
          exposure: "model-only",
          prepareLoadout: ({ callable }) => ({ hiddenDeclarations: callable.map(({ name }) => name) }),
          execute: async () => ({ content: [], details: {} }),
        });
      },
    ],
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
  await session.bindExtensions({});
  await session.prompt("What can you ask?");
  assert.ok(request, "Pi sent a request to the stand-in model");
  assert.deepEqual(request.tools.map((tool) => tool.function.name).sort(), ["decision_ask", "find_tools"]);
});
