// Pins a measured run of the judge. A folder named by PI_DECISIONS_REPLAY_DIR holds the measurement: messages.json, the
// messages a person typed, each with the assistant's text before it ({ text, ctx }), and results.csv, the probability
// the decision model gave each one with its reviewed label. Every message goes through the background
// judge of the Claude Code end, as a transcript entry typed by the person, and a stand-in endpoint answers with the
// recorded probability. The messages filed must be exactly those recorded at 0.5 or more. No message is copied into
// the repository; without the variable the test is skipped.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { judgeInBackground } from "../../lib/claude-hook.mjs";
import { readFront } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { standIn } from "../helpers/stand-in.mjs";

const folder = process.env.PI_DECISIONS_REPLAY_DIR;

/**
 * The rows of a CSV file with a header and quoted fields.
 * @param {string} text
 */
function csv(text) {
  /** @type {string[][]} */
  const rows = [];
  let row = [""];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        row[row.length - 1] += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else row[row.length - 1] += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push("");
    else if (ch === "\n") {
      rows.push(row);
      row = [""];
    } else if (ch !== "\r") row[row.length - 1] += ch;
  }
  if (row.length > 1 || row[0]) rows.push(row);
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

test("the measured messages file exactly the ones the decision model judged at 0.5 or more", {
  skip: !folder,
}, async (t) => {
  const dir = String(folder);
  /** @type {{ text: string, ctx: string }[]} */
  const messages = JSON.parse(readFileSync(join(dir, "messages.json"), "utf8"));
  const results = csv(readFileSync(join(dir, "results.csv"), "utf8")).filter((r) => r.form === "c" && r.run === "1");
  assert.equal(results.length, messages.length, "one recorded answer per message");
  const probability = new Map(results.map((r) => [messages[Number(r.idx)].text.slice(0, 4000), Number(r.p_decision)]));
  const server = await standIn((body) => {
    const p = probability.get(body.state.message);
    assert.notEqual(p, undefined, "every request is one of the measured messages");
    return /** @type {number} */ (p);
  });
  t.after(server.close);
  const home = tempDir("pi-decisions-replay-", t);
  const records = join(home, "records");
  const config = join(home, "config.json");
  writeFileSync(
    config,
    JSON.stringify({ backend: { kind: "folder", path: records }, classifier: { url: server.url, model: "m" } }),
  );
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(home, "state") };
  const transcript = join(home, "session.jsonl");
  let lines = "";
  messages.forEach((m, k) => {
    if (m.ctx)
      lines += `${JSON.stringify({ type: "assistant", uuid: `a-${k}`, message: { role: "assistant", content: [{ type: "text", text: m.ctx }] } })}\n`;
    lines += `${JSON.stringify({ type: "user", uuid: `u-${k}`, promptId: `p-${k}`, sessionId: "replay", origin: { kind: "human" }, message: { role: "user", content: m.text } })}\n`;
  });
  writeFileSync(transcript, lines);
  /** @type {string[]} */
  const outcomes = [];
  for (const [k, m] of messages.entries()) {
    const event = { session_id: "replay", transcript_path: transcript, cwd: home, prompt_id: `p-${k}`, prompt: m.text };
    outcomes.push(await judgeInBackground(event, { env }));
  }
  const expected = results
    .filter((r) => Number(r.p_decision) >= 0.5)
    .map((r) => `u-${r.idx}`)
    .sort();
  const filed = readdirSync(records)
    .filter((n) => n.endsWith(".md"))
    .map((n) => String(readFront(readFileSync(join(records, n), "utf8")).source_message))
    .sort();
  assert.deepEqual(filed, expected);
  assert.equal(outcomes.filter((o) => o === "filed").length, expected.length);
  assert.equal(outcomes.filter((o) => o === "skipped").length, messages.length - expected.length);
  // Of the records filed, the ones the measurement's review labeled real decisions.
  const real = results.filter((r) => Number(r.p_decision) >= 0.5 && r.reviewed_label === "1").length;
  t.diagnostic(`filed ${filed.length} of ${messages.length}; ${real} of them reviewed as decisions`);
});
