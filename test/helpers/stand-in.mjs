// A stand-in decision-model endpoint for tests: a local HTTP server that answers the System One request with a
// probability the test chooses. No test calls a real decision model.
import { createServer } from "node:http";
import { QUESTION_ID } from "../../lib/judge.mjs";

/**
 * A stand-in decision-model endpoint: answers each request with the probability `answer` gives for it, and keeps the
 * requests it got. `answer` may return a promise, to hold a request until the test lets it go; `close` ends every
 * request still held.
 * @param {(body: any) => number | "fail" | Promise<number | "fail">} answer
 */
export async function standIn(answer) {
  /** @type {{ path: string, headers: Record<string, unknown>, body: any }[]} */
  const got = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", async () => {
      const body = JSON.parse(raw);
      got.push({ path: String(req.url), headers: req.headers, body });
      const p = await answer(body);
      if (res.destroyed) return;
      if (p === "fail") {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ answers: { [QUESTION_ID]: { type: "noul", noul: p } } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    got,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve(undefined));
        server.closeAllConnections();
      }),
  };
}
