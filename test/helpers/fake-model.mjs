// A stand-in for an OpenAI-compatible model endpoint, so tests can run real Pi without a network or an
// account. It records each request's system prompt and messages. By default it answers "ok". Give it a
// script to answer with tool calls instead: each request takes the next reply, and "ok" follows the last.

import { createServer } from "node:http";

/** @typedef {{ tool: string, args: Record<string, unknown> } | string} Reply */
/** @typedef {Reply | ((messages: any[]) => Reply)} ScriptStep */

export async function startFakeModel() {
  /** @type {any[]} */
  const systemPrompts = [];
  /** @type {any[][]} */
  const requests = [];
  /** @type {ScriptStep[]} */
  let script = [];
  let calls = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      /** @type {Record<string, any>} */
      let request = {};
      try {
        request = JSON.parse(body || "{}");
      } catch {
        // Not JSON; answer anyway.
      }
      const messages = request.messages ?? [];
      requests.push(messages);
      const system = messages
        .filter((/** @type {any} */ m) => m.role === "system" || m.role === "developer")
        .map((/** @type {any} */ m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      systemPrompts.push(system);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (/** @type {any} */ delta, /** @type {string | null} */ finish = null) =>
        `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const step = script.shift() ?? "ok";
      const reply = typeof step === "function" ? step(messages) : step;
      if (typeof reply === "string") {
        res.write(chunk({ role: "assistant", content: reply }));
        res.write(chunk({}, "stop"));
      } else {
        calls += 1;
        const call = { index: 0, id: `call_${calls}`, type: "function" };
        res.write(
          chunk({
            role: "assistant",
            tool_calls: [{ ...call, function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }],
          }),
        );
        res.write(chunk({}, "tool_calls"));
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    systemPrompts,
    requests,
    /** @param {ScriptStep[]} replies */
    setScript: (replies) => {
      script = [...replies];
    },
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

/** Fresh settings for an interactive run against the fake model. */
export function fakePiSettings() {
  return { defaultProvider: "fake-provider", defaultModel: "fake-model", radiusIntroShown: true };
}

/**
 * The models.json that points Pi at the fake endpoint.
 * @param {any} baseUrl
 */
export function fakeModelsJson(baseUrl) {
  return {
    providers: {
      "fake-provider": {
        baseUrl,
        api: "openai-completions",
        apiKey: "not-a-real-key",
        models: [{ id: "fake-model", name: "Fake model", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
      },
    },
  };
}
