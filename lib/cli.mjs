// The code of the pi-decisions command. bin/pi-decisions starts it.
//
// pi-decisions --version, alone, prints the version.
//
// pi-decisions file-transcript: files a human-typed message from a Claude Code transcript.
//
//   pi-decisions file-transcript --transcript FILE --message UUID [--title TEXT] [--project NAME] [--vault NAME] [--work ID]
//
// Reads the transcript without changing Claude Code. Refuses tool results, including question-tool answers, and
// subagent messages. Records go through the configured backend, and the command prints the checked receipt as JSON.
//
// pi-decisions close: closes a form whose open questions were all settled elsewhere, without opening the session that
// asked it (lib/close.mjs).
//
//   pi-decisions close --form ID --reference TEXT
//
// Prints each session it closed the form in as JSON. Files no answer.
import { parseArgs } from "node:util";
import { checkReceipt, file, payload, stageableText } from "./backend.mjs";
import { closeEverywhere, sessionsFolder } from "./close.mjs";
import { optionsOf } from "./commands.mjs";
import { loadConfig } from "./config.mjs";
import { msg } from "./messages.mjs";
import { fileName, newDecisionId, readFront, renderRecord } from "./record.mjs";
import { formAlreadyDone, formNotClosed, formNotFound } from "./replies.mjs";
import { findTyped, readTranscript } from "./transcript.mjs";
import { VERSION } from "./version.mjs";

const NAMES = ["pi-decisions file-transcript", "pi-decisions close"];
/** The usage line of a command, from the table of commands in lib/commands.mjs, which the README's table matches. */
const usageOf = (/** @type {string} */ name) =>
  msg("cli", "usage", {
    name,
    options: optionsOf(name)
      .map((o) => (o.required ? `${o.name} ${o.value}` : `[${o.name} ${o.value}]`))
      .join(" "),
  });

export async function main(argv = process.argv.slice(2), env = process.env, out = console.log, err = console.error) {
  const [command, ...rest] = argv;
  if (command === "--version" && !rest.length) {
    out(VERSION);
    return 0;
  }
  const name = `pi-decisions ${command}`;
  if (!NAMES.includes(name)) {
    err(NAMES.map(usageOf).join("\n"));
    return 2;
  }
  const options = optionsOf(name);
  /** @type {Record<string, string | undefined>} */
  let values;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: Object.fromEntries(options.map((o) => [o.name.slice(2), { type: /** @type {const} */ ("string") }])),
      strict: true,
    }));
  } catch (error) {
    err(`${error instanceof Error ? error.message : error}\n${usageOf(name)}`);
    return 2;
  }
  // A close names what settled the form, so blank text is as good as none there.
  const given = (/** @type {string | undefined} */ value) => (command === "close" ? value?.trim() : value);
  if (options.some((o) => o.required && !given(values[o.name.slice(2)]))) {
    err(usageOf(name));
    return 2;
  }
  return command === "close" ? close(values, env, out, err) : fileTranscript(values, env, out, err);
}

/** @typedef {Record<string, string | undefined>} Values */
/** @typedef {(text: string) => void} Print */

/** @param {Values} values @param {Values} env @param {Print} out @param {Print} err */
function close(values, env, out, err) {
  const formId = (values.form ?? "").trim();
  const folder = sessionsFolder(env);
  let done;
  try {
    done = closeEverywhere(folder, formId, (values.reference ?? "").trim());
  } catch (error) {
    err(formNotClosed(folder, error instanceof Error ? error.message : String(error)));
    return 1;
  }
  const { closed, failed, found } = done;
  for (const { file: path, error } of failed) err(formNotClosed(path, error));
  if (closed.length) out(JSON.stringify({ formId, closed }));
  // A file that failed may hold the form, so then nothing is known about the form itself.
  else if (failed.length) return 1;
  else if (found) err(formAlreadyDone(formId));
  else err(formNotFound(formId, folder));
  return closed.length && !failed.length ? 0 : 1;
}

/** @param {Values} values @param {Values} env @param {Print} out @param {Print} err */
async function fileTranscript(values, env, out, err) {
  let entries;
  try {
    entries = readTranscript(values.transcript ?? "");
  } catch (error) {
    err(msg("cli", "transcriptUnread", { error: error instanceof Error ? error.message : error }));
    return 1;
  }
  const config = loadConfig(env);
  const found = findTyped(entries, values.message ?? "");
  if (!found.ok) {
    err(msg("cli", "refused", { reason: found.reason }));
    return 1;
  }
  if (config.problem) {
    err(msg("cli", "refused", { reason: config.problem }));
    return 1;
  }
  const decision = {
    id: newDecisionId(),
    question: null,
    asked: found.asked,
    title: values.title ?? undefined,
    project: values.project ?? null,
    vault: values.vault ?? null,
    work: values.work ?? null,
    kind: /** @type {const} */ ("typed"),
    answer: found.text,
    note: "",
    answeredAt: found.at ?? new Date().toISOString(),
    source: {
      harness: "claude-code",
      session: found.session,
      transcript: values.transcript ?? null,
      message: values.message ?? null,
    },
    capturedBy: `pi-decisions ${VERSION}`,
  };
  const markdown = renderRecord(decision);
  const sent = payload("write", {
    id: decision.id,
    fileName: fileName(decision),
    markdown,
    front: readFront(markdown),
  });
  try {
    const onStageable = (
      /** @type {string} */ folder,
      /** @type {string} */ _location,
      /** @type {import("./backend.mjs").Stageable} */ reasons,
    ) => err(stageableText(folder, reasons));
    const receipt = checkReceipt(await file(sent, config.backend, process.cwd(), { onStageable }), sent);
    out(JSON.stringify(receipt));
    return 0;
  } catch (error) {
    err(msg("cli", "notFiled", { error: error instanceof Error ? error.message : error }));
    return 1;
  }
}
