// Claude Code question-tool results are not typed messages, even when they contain text entered in the picker.
// Exercise the real CLI with fixture transcripts and a temporary backend, never the user's settings or records.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const cli = fileURLToPath(new URL("../../bin/pi-decisions", import.meta.url));
const QUESTIONS = [
  {
    question: "Which storage should the cache use?",
    header: "Storage",
    multiSelect: false,
    options: [{ label: "Memory (Recommended)" }, { label: "Disk" }],
  },
  {
    question: "Which checks should run before a release?",
    header: "Checks",
    multiSelect: true,
    options: [{ label: "Unit" }, { label: "Lint" }, { label: "Types" }],
  },
];

/** @param {Record<string, any>} [overrides] */
function picker(overrides = {}) {
  return {
    type: "user",
    uuid: "u-answer",
    sessionId: "s-1",
    timestamp: "2026-11-09T15:00:00.000Z",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu-1", content: "Your questions have been answered" }],
    },
    toolUseResult: {
      questions: QUESTIONS,
      answers: { [QUESTIONS[0].question]: "Disk", [QUESTIONS[1].question]: "Unit, Types" },
      annotations: { [QUESTIONS[0].question]: { notes: "until the cache gets big" } },
    },
    ...overrides,
  };
}

/** @param {Record<string, any>} [answer] */
function transcript(answer = picker()) {
  const dir = tempDir();
  const path = join(dir, "session.jsonl");
  const entries = [
    {
      type: "assistant",
      uuid: "a-ask",
      sessionId: "s-1",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu-1", name: "AskUserQuestion", input: { questions: QUESTIONS } }],
      },
    },
    answer,
  ];
  writeFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  const records = join(dir, "records");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: records } }));
  return { dir, path, records, config };
}

/** @param {ReturnType<typeof transcript>} fixture @param {string[]} args */
function run(fixture, args) {
  const result = spawnSync(process.execPath, [cli, "file-transcript", "--transcript", fixture.path, ...args], {
    cwd: fixture.dir,
    env: {
      ...process.env,
      HOME: fixture.dir,
      XDG_CONFIG_HOME: fixture.dir,
      PI_DECISIONS_CONFIG: fixture.config,
    },
    encoding: "utf8",
    timeout: 5000,
    killSignal: "SIGKILL",
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const files = existsSync(fixture.records) ? readdirSync(fixture.records) : [];
  return { ...result, files };
}

/**
 * @param {ReturnType<typeof run>} result
 * @param {RegExp} expected  the reason this refusal must give
 */
function refused(result, expected) {
  assert.deepEqual(result.files, [], `exit=${result.status}, stdout=${result.stdout}, stderr=${result.stderr}`);
  assert.notEqual(result.status, 0, result.stderr);
  assert.equal(result.stdout, "", "a refusal prints no successful receipt");
  assert.match(result.stderr, expected);
}

for (const args of [["--picked"], ["--picked", "--tool-use", "toolu-1"]]) {
  test(`the CLI refuses ${args.join(" ")} instead of filing option and multiple-choice answers`, () => {
    const fixture = transcript();
    refused(run(fixture, args), /^Unknown option '--picked'/);
    refused(run(fixture, args), /^Unknown option '--picked'/);
  });
}

test("text entered in a Claude Code picker's own field is still a tool result", () => {
  const fixture = transcript(picker({ toolUseResult: { answers: { [QUESTIONS[0].question]: "an external drive" } } }));
  refused(run(fixture, ["--picked"]), /^Unknown option '--picked'/);
  refused(run(fixture, ["--message", "u-answer"]), /^refused: a tool result is not a typed message/);
});

test("closed and subagent question-tool results file nothing through either CLI path", () => {
  for (const answer of [
    picker({
      message: { content: [{ type: "tool_result", tool_use_id: "toolu-1", is_error: true, content: "Closed" }] },
    }),
    picker({ isSidechain: true }),
  ]) {
    const fixture = transcript(answer);
    refused(run(fixture, ["--picked"]), /^Unknown option '--picked'/);
    refused(
      run(fixture, ["--message", "u-answer"]),
      /** @type {any} */ (answer).isSidechain
        ? /^refused: a subagent's message is not typed by the person/
        : /^refused: a tool result is not a typed message/,
    );
  }
});

test("--message refuses picker results with missing, malformed, tool, or human origin", () => {
  for (const origin of [undefined, null, "human", [], { kind: 1 }, { kind: "tool" }, { kind: "human" }]) {
    const fixture = transcript(picker({ origin }));
    refused(run(fixture, ["--message", "u-answer"]), /^refused: a tool result is not a typed message/);
    refused(run(fixture, ["--message", "u-answer", "--tool-use", "toolu-1"]), /^Unknown option '--tool-use'/);
  }
});

test("text blocks cannot hide a tool result from --message", () => {
  const fixture = transcript(
    picker({
      origin: { kind: "human" },
      message: {
        role: "user",
        content: [
          { type: "text", text: "Disk" },
          { type: "tool_result", tool_use_id: "toolu-1", content: "Disk" },
        ],
      },
    }),
  );
  refused(run(fixture, ["--message", "u-answer"]), /^refused: a tool result is not a typed message/);
});

test("a tool-result envelope with text-only content cannot pass as a typed message", () => {
  for (const toolUseResult of [picker().toolUseResult, null, "Disk", []]) {
    const fixture = transcript(
      picker({ origin: { kind: "human" }, message: { role: "user", content: "Disk" }, toolUseResult }),
    );
    refused(run(fixture, ["--message", "u-answer"]), /^refused: a tool result is not a typed message/);
  }
});

test("--tool-use cannot redirect even a genuine typed message into the picker path", () => {
  const fixture = transcript({
    type: "user",
    uuid: "u-typed",
    origin: { kind: "human" },
    message: { role: "user", content: "Use disk" },
  });
  refused(run(fixture, ["--message", "u-typed", "--tool-use", "toolu-1"]), /^Unknown option '--tool-use'/);
});

test("plain and queued text still require valid human provenance", () => {
  for (const origin of [undefined, null, "human", [], { kind: 1 }, { kind: "tool" }]) {
    for (const entry of [
      { type: "user", origin, message: { role: "user", content: "Use disk" } },
      { type: "attachment", attachment: { type: "queued_command", origin, prompt: "Use disk" } },
    ]) {
      const fixture = transcript({ ...entry, uuid: "u-typed" });
      // A queued message with a bad origin is not a message the person queued; a plain one names its origin.
      const reason =
        entry.type === "attachment"
          ? /^refused: an attachment other than a message the person queued/
          : new RegExp(
              `^refused: the message's origin is ${/** @type {any} */ (origin)?.kind === 1 ? "1" : /** @type {any} */ (origin)?.kind === "tool" ? "tool" : "missing"}, not human`,
            );
      refused(run(fixture, ["--message", "u-typed"]), reason);
    }
  }
});

test("the CLI still files exact typed and queued human text through the configured backend", () => {
  const text = "  Use disk.\n\nKeep the backup.  ";
  for (const entry of [
    { type: "user", origin: { kind: "human" }, message: { role: "user", content: text } },
    { type: "attachment", attachment: { type: "queued_command", origin: { kind: "human" }, prompt: text } },
  ]) {
    const fixture = transcript({ ...entry, uuid: "u-typed", sessionId: "s-1", timestamp: "2026-11-09T15:00:00Z" });
    const result = run(fixture, ["--message", "u-typed", "--project", "example"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.files.length, 1);
    const receipt = JSON.parse(result.stdout);
    const record = readFileSync(join(fixture.records, result.files[0]), "utf8");
    assert.equal(receipt.bytes, Buffer.byteLength(record));
    assert.match(record, /## Owner's answer \(verbatim, captured\)\n\n> {3}Use disk\.\n>\n> Keep the backup\. {2}\n/);
    assert.match(record, /^project: "example"$/m);
    assert.match(record, /^source_message: "u-typed"$/m);
  }
});
