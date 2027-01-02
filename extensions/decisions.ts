// Decisions asked of the person at the keyboard, and their answers filed as decision records.
//
// decision_ask shows a form of one to four questions in a DECISION panel docked directly above the editor and returns at
// once; exactly what the person picked or typed reaches the model later as a message, so asking never holds the
// session. Filing starts the moment the person answers and never delays the answer. The panel stays until the person
// answers or closes it; ↓ from its last row, or text typed while choosing, hands the keys to the prompt, and ↑ there
// gives them back. Alt+D or a click brings back a panel closed with Escape, /question the last question, and /answer and
// /decide file the person's own words. decision_close closes a waiting form already settled elsewhere.
// decision_interpret adds an agent's reading of a filed answer in its own marked section. Other packages ask through Pi's event bus (lib/contract.mjs).

import { randomBytes } from "node:crypto";
import {
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { decodeKittyPrintable, isKeyRelease, Key, matchesKey } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { agentText, decideText, linksText } from "../lib/agent-text.mjs";
import { listedWhere, stageableText } from "../lib/backend.mjs";
import {
  answerCard,
  asideLine,
  clickRow,
  keptState,
  plain,
  press,
  questionCard,
  settledCard,
  startState,
  takesText,
} from "../lib/card.mjs";
import { describedWithChanges } from "../lib/changes.mjs";
import { command, describe, REOPEN_KEY, registeredName, wordsOf } from "../lib/commands.mjs";
import { CompactionGate } from "../lib/compaction-gate.mjs";
import { loadConfig } from "../lib/config.mjs";
import { listen, sendAnswer, sendFiled, sendSettled } from "../lib/contract.mjs";
import {
  ANSWER_ENTRY,
  BY_COMMAND,
  Desk,
  OPEN_ENTRY,
  OUTBOX_ENTRY,
  PANEL_ENTRY,
  REMOVED_ENTRY,
  retryDelaysFrom,
  SETTLED_ENTRY,
  TOLD_ENTRY,
} from "../lib/desk.mjs";
import { listenToDisplays, sendForms } from "../lib/displays.mjs";
import { INFO_ENTRY, renderInfoStrip } from "../lib/info-strip.mjs";
import { msg } from "../lib/messages.mjs";
import { PanelFocus, VIEWPORT_MARK } from "../lib/panel-focus.mjs";
import { panelHeight } from "../lib/panel-height.mjs";
import { checkForm, LIMITS } from "../lib/question.mjs";
import { addInterpretation } from "../lib/record.mjs";
import {
  closedByAgent,
  closedHow,
  listLine,
  NOTHING_TO_RETRY,
  notJudged,
  RETRY_HINT,
  retriedFiled,
  stillNotFiled,
} from "../lib/replies.mjs";
import { savesEnded, trackSave } from "../lib/saves.mjs";
import { companyName, markIdFor } from "../lib/vendor/provider-marks.mjs";
import { VERSION } from "../lib/version.mjs";

type Form = Extract<ReturnType<typeof checkForm>, { ok: true }>["form"];
type Answer = { questionId: string; kind: "option" | "typed" | "none"; answer: string | string[] | null; note: string };
type FormResult = {
  kind: "submitted" | "closed" | "chat" | "aside" | "explain";
  answers: Answer[];
  /** Where an answer not given in this terminal came from, for its record. */
  source?: Record<string, string | null>;
};
/** What a panel holds: its page, its row, and the words typed in it. */
type PanelState = ReturnType<typeof startState>;
/** How a panel ends with its form set aside: Escape ("aside") or Explain. */
const setsAside = (result: FormResult) => result.kind === "aside" || result.kind === "explain";

/** The key that brings back a form set aside; lib/commands.mjs says how it shares the key with the editor. */
export { REOPEN_KEY };

/** Whether a mouse event is a left click. */
const isClick = (event: { type: string; button: string }) =>
  event.button === "left" && (event.type === "click" || event.type === "press");

/** The form size limits, with the configured question length applied. */
const formLimits = () => ({ ...LIMITS, question: loadConfig().maxQuestionLength });

const ChangeSchema = Type.Object(
  {
    decision: Type.String({ description: "The id of the older decision" }),
    date: Type.String({ description: "Its day, such as 2026-11-24" }),
    about: Type.String({
      description:
        "What it decided, in plain words that make sense to someone who has forgotten it, at most 200 characters",
    }),
    extent: Type.Union([Type.Literal("whole"), Type.Literal("part")], {
      description: "whole when nothing of it stays valid, otherwise part",
    }),
    noLongerValid: Type.Optional(
      Type.String({ description: "For part: what in it is no longer valid, at most 300 characters" }),
    ),
  },
  { additionalProperties: false },
);

const OptionSchema = Type.Object(
  {
    label: Type.String({
      description: "Short plain name for the choice, as the person will see it, at most 200 characters",
    }),
    description: Type.Optional(
      Type.String({
        description:
          "What this choice changes in practice, in plain words. Say when it changes nothing today. At most 500 characters",
      }),
    ),
    preview: Type.Optional(
      Type.String({
        description: "Optional example, diff or layout shown under the option while it is selected, at most 8 KiB",
      }),
    ),
    changes: Type.Optional(
      Type.Array(ChangeSchema, { description: "The person's older decisions that picking this option would change" }),
    ),
  },
  { additionalProperties: false },
);

const QuestionSchema = Type.Object(
  {
    question: Type.String({
      description:
        "One self-contained question in plain words. Name the subject. At most 500 characters by default (maxQuestionLength in settings). Put background detail in context",
    }),
    header: Type.Optional(Type.String({ description: "Short name for the question's tab, at most 12 characters" })),
    options: Type.Array(OptionSchema, { description: "Two to four distinct choices" }),
    recommended: Type.Union([Type.String(), Type.Array(Type.String())], {
      description: "The label of the option you recommend; for a multiSelect question, one or more labels",
    }),
    multiSelect: Type.Optional(Type.Boolean({ description: "true when the person may choose more than one option" })),
  },
  { additionalProperties: false },
);

const AskParams = Type.Object(
  {
    questions: Type.Array(QuestionSchema, { description: "One to four questions, shown as one form" }),
    context: Type.Optional(
      Type.String({
        description:
          "Facts needed to choose: what happened, why now, what works today versus what is planned, and why you recommend your pick. Give numbers with their source. Omit internal identifiers and log details the person cannot act on",
      }),
    ),
    project: Type.Optional(Type.String({ description: "The project the decisions belong to" })),
    vault: Type.Optional(Type.String({ description: "The vault the decisions belong to, when no project applies" })),
    work: Type.Optional(Type.String({ description: "The ticket or work item they belong to" })),
  },
  { additionalProperties: false },
);

const InterpretParams = Type.Object(
  {
    decisionId: Type.String({ description: "The decision's id, from the answer" }),
    text: Type.String({
      description:
        "In plain sentences, what the answer changes in your work. It is filed in its own agent section; the person's words are never changed",
    }),
  },
  { additionalProperties: false },
);

const ESC = "\u001b";
const MOUSE_SGR = new RegExp(`^${ESC}\\[<\\d+;\\d+;\\d+[Mm]$`);
const MOUSE_X10 = `${ESC}[M`;
const PASTE = new RegExp(`^${ESC}\\[200~([\\s\\S]*)${ESC}\\[201~$`);
/** Whether the input is one typed character: no escape sequence and no control character. */
const isTypedText = (data: string) => [...data].length === 1 && !hasControl(data);
/** The character the input types, sent as itself or as an escape sequence, or undefined for a key that types nothing. */
const typedCharacter = (data: string) => (isTypedText(data) ? data : decodePrintable(data));
/** The characters that are panel keys while the person chooses, pressed on their own. */
const PANEL_CHARACTER = /^[1-9 ]$/;
/** Whether the text holds a control character, which makes it a key, not typed text. */
const hasControl = (text: string) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

const MODIFY_OTHER_KEYS = new RegExp(`^${ESC}\\[27;(\\d+);(\\d+)~$`);
/** Shift, Caps Lock and Num Lock: the modifiers that leave a key a typed character. */
const TYPING_MODIFIERS = 1 | 64 | 128;
/**
 * The character a key sent as an escape sequence types, or undefined. pi-tui exports a decoder for the Kitty protocol
 * only, so xterm's modifyOtherKeys is read here by the rule Pi's editor uses.
 */
function decodePrintable(data: string): string | undefined {
  const typed = decodeKittyPrintable(data) ?? decodeOtherKey(data);
  const code = typed?.codePointAt(0) ?? 0;
  // DEL and the control characters U+0080 to U+009F type nothing, as those below the space do.
  return code < 32 || (code >= 127 && code < 160) ? undefined : typed;
}

function decodeOtherKey(data: string): string | undefined {
  const other = MODIFY_OTHER_KEYS.exec(data);
  if (!other || (Number(other[1]) - 1) & ~TYPING_MODIFIERS) return undefined;
  const code = Number(other[2]);
  return code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
}

/** Input the panel leaves to Pi: Ctrl+C and Ctrl+D, and mouse reports. */
function passesThrough(data: string): boolean {
  return matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+d") || MOUSE_SGR.test(data) || data.startsWith(MOUSE_X10);
}

/** The keys in one read from the terminal: one key, or each character of pasted or fast-typed text. */
function keysIn(data: string): string[] {
  const pasted = PASTE.exec(data);
  const text = pasted ? pasted[1] : data;
  if (!pasted && (text.startsWith(ESC) || hasControl(text))) return [keyName(text)];
  return [...text].map((ch) => (ch === " " || ch === "\n" || ch === "\r" ? "space" : ch));
}

/** The key name lib/card.mjs understands, or the typed text. */
export function keyName(data: string): string {
  if (matchesKey(data, Key.up)) return "up";
  if (matchesKey(data, Key.down)) return "down";
  if (matchesKey(data, Key.left)) return "left";
  if (matchesKey(data, Key.right)) return "right";
  if (matchesKey(data, Key.enter)) return "enter";
  if (matchesKey(data, Key.escape)) return "escape";
  if (matchesKey(data, Key.tab)) return "tab";
  if (matchesKey(data, Key.backspace)) return "backspace";
  if (matchesKey(data, Key.space)) return "space";
  if (matchesKey(data, Key.pageUp)) return "pageUp";
  if (matchesKey(data, Key.pageDown)) return "pageDown";
  const typed = decodePrintable(data);
  if (typed === " ") return "space";
  return typed !== undefined && !hasControl(typed) ? typed : data;
}

/**
 * Who wrote an interpretation, for the record's "Written by" line: the model's company by its official name and the
 * model, such as "Anthropic example-model". The provider follows as "through <name>" when it has a name other than that
 * company's: its company's official name when its id names one, else the display name it registered with Pi. With no
 * company known for the model, the model is written alone, as in "route-7" or "route-7 through Acme Router". A provider
 * id, such as a subscription's, is a machine name and is never written. Company names come from the shared marks file,
 * so they match every package's; its fallback to the provider id is not used here.
 */
export function writtenBy(context: {
  model?: { provider: string; id: string };
  modelRegistry?: { getRegisteredProviderConfig?: (name: string) => { name?: string } | undefined };
}): string {
  const model = context.model;
  if (!model) return "an agent";
  let registered: string | undefined;
  try {
    registered = context.modelRegistry?.getRegisteredProviderConfig?.(model.provider)?.name;
  } catch {
    registered = undefined;
  }
  // A company only when the shared marks file knows one; its fallback would be the provider id.
  const known = (modelId: string | undefined) =>
    markIdFor(model.provider, modelId) ? companyName(model.provider, modelId) : undefined;
  const company = known(model.id);
  const through = known(undefined) ?? (registered?.trim() || undefined);
  const named = through !== undefined && through !== company;
  return `${company ? `${company} ` : ""}${model.id}${named ? ` through ${through}` : ""}`;
}

/** The entry that names in a session the tools this package turned on. Pi names them only with the first request. */
const ADDED_ENTRY = "pi-decisions-tools-added";

/** The names in such an entry, and none for every other one. */
const addedTools = (entry: SessionEntry): string[] =>
  entry.type === "custom" && entry.customType === ADDED_ENTRY
    ? ((entry.data as { tools?: string[] } | undefined)?.tools ?? [])
    : [];

/**
 * The tools of this session for which Pi itself knows whether they were on. Pi turns every other late tool on, and so it
 * does with all of them when it did not restore the session's tools.
 */
function restoredTools(pi: ExtensionAPI, context: ExtensionContext, reload: boolean): Set<string> {
  const mentioned = new Set<string>();
  const on = new Set<string>();
  // A tool that was there, and that a later request went out without: the person had switched it off before.
  const added = new Set<string>();
  for (const entry of context.sessionManager.getBranch()) {
    for (const name of addedTools(entry)) added.add(name);
    if (entry.type !== "message" || entry.message.role !== "system") continue;
    for (const name of added) mentioned.add(name);
    for (const { name } of entry.message.toolsRemoved ?? []) mentioned.add(name) && on.delete(name);
    for (const { name } of entry.message.toolsAdded ?? []) mentioned.add(name) && on.add(name);
  }
  if (reload) for (const name of added) mentioned.add(name);
  if (reload || mentioned.size === 0) return mentioned;
  const end = process.argv.indexOf("--");
  const options = end < 0 ? process.argv : process.argv.slice(0, end);
  // With --no-builtin-tools, Pi restores nothing.
  if (options.some((option) => option === "--no-builtin-tools" || option === "-nbt")) return new Set();
  // A program that embeds Pi can ask for the same, and an extension is not told. When no built-in tool of the session is
  // on, a tool that was on is turned on again, unless --tools takes it away. When the program names one built-in tool, this
  // cannot be seen, and our tools stay off.
  const active = new Set(pi.getActiveTools());
  const builtIn = pi.getAllTools().filter(({ sourceInfo }) => sourceInfo.source === "builtin");
  if (builtIn.some(({ name }) => on.has(name) && active.has(name))) return mentioned;
  const listed = options.flatMap((value, i) =>
    ["--tools", "-t"].includes(options[i - 1] ?? "") ? value.split(",").map((name) => name.trim()) : [],
  );
  for (const name of on) if (!listed.includes(`-${name}`)) mentioned.delete(name);
  return mentioned;
}

/**
 * Where another package's tool comes from. The address of a package can hold a password, so only a plain npm name is
 * shown as Pi lists it, and the file's path otherwise.
 */
export function cameFrom({ source, path }: { source: string; path: string }): string {
  return /^npm:(@[\w.-]+\/)?[\w.-]+(@[\w.^~-]+)?$/.test(source) ? source : path;
}

/** What the ask tool returns: the question is open, the answer comes as a message, and what to do meanwhile. */
function askedText(formId: string, duplicate = false): string {
  const open = duplicate ? agentText("alreadyOpen", { formId }) : agentText("asked", { formId });
  return agentText("askedRest", { open });
}

/** Calls Pi makes with arguments the schema no longer lists: `blocking` is dropped, since no call waits. */
function askArguments<T>(args: T): T {
  if (!args || typeof args !== "object" || !("blocking" in args)) return args;
  const { blocking: _ignored, ...rest } = args as Record<string, unknown>;
  return rest as T;
}

/** Resolves with "stopped" when the signal fires; `off` stops listening. */
function whenStopped(signal: AbortSignal | undefined) {
  let off = () => {};
  const stopped = new Promise<"stopped">((resolve) => {
    if (!signal) return;
    if (signal.aborted) return resolve("stopped");
    const onAbort = () => resolve("stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    off = () => signal.removeEventListener("abort", onAbort);
  });
  return { stopped, off: () => off() };
}

/** What the model reads: each question and the person's words, quoted, and nothing left to file. */
export function answerText(form: Form, result: FormResult, decisionIds: string[]): string {
  const subject =
    form.questions.length === 1
      ? agentText("oneQuestion", { question: form.questions[0].text })
      : agentText("manyQuestions");
  if (result.kind === "closed") return agentText("closedUnanswered", { subject });
  if (result.kind === "chat") return agentText("choseChat", { subject });
  const lines = form.questions.map((q, i) => {
    const a = result.answers[i];
    const said =
      !a || a.answer === null
        ? agentText("didNotAnswer")
        : agentText(a.kind === "typed" ? "typed" : "picked", { answer: JSON.stringify(a.answer) });
    const note = a?.note ? agentText("answerNote", { note: JSON.stringify(a.note) }) : "";
    return form.questions.length === 1
      ? agentText("personSaid", { said, note })
      : agentText("numberedSaid", { n: i + 1, question: q.text, said, note });
  });
  const filing = decisionIds.length
    ? agentText(decisionIds.length > 1 ? "filingMany" : "filingOne", { ids: decisionIds.join(", ") })
    : "";
  return `${lines.join("\n")}${filing}${linksText(form, result.answers, loadConfig().linkCommand)}`;
}

/**
 * What the model reads when the person answers questions of an earlier form after its panel went away: with /answer,
 * or in the panel brought back by /question. It names the questions and the tool call that asked them, then gives the
 * person's words as a panel answer gives them.
 */
function lateAnswerText(form: Form, indexes: number[], answers: Answer[], decisionIds: string[]): string {
  const view = { ...form, questions: indexes.map((i) => form.questions[i]) };
  const asked = form.callId ? agentText("toolCall", { callId: form.callId }) : "";
  const head =
    indexes.length === 1
      ? agentText("lateOne", { question: view.questions[0].text, asked })
      : agentText("lateMany", { count: indexes.length, asked });
  return `${head}\n${answerText(view, { kind: "submitted", answers }, decisionIds)}`;
}

/** What /decisions says below the waiting questions. */
const HINTS = {
  answerHint: msg("pi", "answerHint"),
  answerOnScreenHint: msg("pi", "answerOnScreenHint"),
  questionHint: msg("pi", "questionHint"),
};
/** The skill Explain loads when Pi has one by this name. pi-decisions neither ships nor needs it. */
const EXPLAIN_SKILL = "wait-what";

/** What the model is asked when the person chooses Explain on a question. */
export function explainText(form: Form, page: number): string {
  const q = form.questions[Math.min(page, form.questions.length - 1)];
  const whose = form.from === "model" ? agentText("yourQuestion") : agentText("askersQuestion", { from: form.from });
  const options = q.options
    .map((o) => {
      const said = describedWithChanges(o).split("\n").join(". ");
      return said ? `${JSON.stringify(o.label)} (${said})` : JSON.stringify(o.label);
    })
    .join(", ");
  const background = form.context ? agentText("explainBackground", { context: JSON.stringify(form.context) }) : "";
  const recommended = agentText("explainRecommended", {
    labels: q.recommended.map((r) => JSON.stringify(r)).join(", "),
  });
  return agentText("explain", {
    whose,
    question: q.text,
    formId: form.id,
    background,
    options,
    recommended,
  });
}

const empty = { render: () => [] as string[], invalidate: () => {} };

/** The gate's ceiling on waiting for Pi to go idle. PI_DECISIONS_IDLE_LIMIT_MS (milliseconds) is for tests only. */
function idleLimit(): number | undefined {
  const ms = Number(process.env.PI_DECISIONS_IDLE_LIMIT_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** A duration for the person: "10 minutes", "1 minute", or seconds below a minute. */
const minutes = (ms: number) => {
  const m = Math.round(ms / 60_000);
  if (m >= 1) return msg("pi", m === 1 ? "minute" : "minutes", { count: m });
  const sec = Math.max(1, Math.round(ms / 1000));
  return msg("pi", sec === 1 ? "second" : "seconds", { count: sec });
};

export default function decisions(pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  /**
   * False once Pi shuts this instance down (a reload, a session switch, quit). Pi makes the instance's pi and context
   * throw from then on, so work still running here (a filing, a timer, an answer on its way) checks this first and
   * leaves the rest to the next instance, which files unfiled answers and shows open questions again.
   */
  let alive = true;
  let cwd = process.cwd();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** Runs fn after ms, unless the instance has been shut down by then. */
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (alive) fn();
    }, ms);
    timer.unref?.();
    timers.add(timer);
  };
  /** Forms to show set aside first, because they were open when the last instance stopped. */
  const startAside = new Set<string>();
  // Pi's card margin, its outputPad setting. Pi passes it to tool renderers only, so entry renderers and widgets read the
  // setting here, through Pi's own settings manager for the default. An instance left stale by a reload keeps the
  // last value it read.
  let padSetting: unknown;
  let padValue = SettingsManager.inMemory().getOutputPad();
  const outputPad = () => {
    let setting: unknown;
    try {
      setting = pi.getSettings().outputPad;
    } catch {
      return padValue;
    }
    if (setting !== padSetting) {
      padSetting = setting;
      padValue = SettingsManager.inMemory(setting === undefined ? {} : { outputPad: setting as 0 | 1 }).getOutputPad();
    }
    return padValue;
  };
  /** Answered cards opened or closed by a click, by entry id, with the Ctrl+O state the click was made under. */
  const clickedOpen = new Map<string, { open: boolean; global: boolean }>();
  /**
   * Forms set aside, oldest first. `settle(null)` brings the panel back; `settle(result)` ends it with that result, as
   * when /answer answers a question set aside.
   */
  const aside: { form: Form; settle: (result: FormResult | null) => void }[] = [];
  /** Whether a form's panel is set aside. */
  const isAside = (formId: string) => aside.some((a) => a.form.id === formId);
  /** Whether a panel is on screen: its keys go to it, and the commands below wait for it to close. */
  let panelOpen = false;
  let openPanel:
    | { formId: string; form: Form; state: () => PanelState; toPanel: () => void; end: (result: FormResult) => void }
    | undefined;
  /** A person's terminal action won, but the Desk has not recorded it yet. */
  const ownerFinishing = new Set<string>();
  /** Gives Pi's focus back from the open panel, at a reload or shutdown. */
  let releasePanelFocus: (() => void) | undefined;
  const states = new Map<string, ReturnType<typeof startState>>();
  /**
   * Keeps where a panel was left in the session (PANEL_ENTRY): its row, options picked, typed words, note and open field.
   * A reload, a resume or a restart brings a question set aside back as it was left, so Enter there does what it did.
   */
  function keepPanel(formId: string, state: ReturnType<typeof startState>) {
    if (!alive) return;
    try {
      pi.appendEntry(PANEL_ENTRY, { formId, state });
    } catch {
      // a replaced session: the panel comes back on its recommended row
    }
  }
  /** Keeps the open panel's place when Pi stops with it on screen. */
  let keepOpenPanel: (() => void) | undefined;

  const desk = new Desk({
    version: VERSION,
    append: (type, data) => {
      if (alive) pi.appendEntry(type, data);
    },
    // A backend setting that cannot be used fails the save, which keeps the answer in the session and says why.
    backend: () => {
      const { backend, problem } = loadConfig();
      if (problem) throw new Error(problem);
      return backend;
    },
    cwd: () => cwd,
    source: () => ({
      harness: "pi",
      session: ctx?.sessionManager.getSessionId() ?? null,
      session_file: ctx?.sessionManager.getSessionFile() ?? null,
    }),
    show: (form, waiting, turn) => show(form as Form, waiting, turn) as never,
    retryDelaysMs: retryDelaysFrom(process.env),
    alive: () => alive,
    // A record saved where git could stage it: the person is warned once per session for each folder.
    onStageable: (folder, _location, reasons) =>
      tellOnce(
        `stageable:${reasons.notIgnored}:${reasons.tracked.length > 0}:${folder}`,
        stageableText(folder, reasons),
      ),
    // Every save the Desk starts is one a quit waits for, across a reload.
    onSaving: trackSave,
    onOpen: () => sendOpenForms(),
    onFiled: (item, decision) => {
      if (!alive) return;
      // A status change redraws the screen, so the answer card shows where the record went.
      ctx?.ui.setStatus(
        "pi-decisions",
        msg("pi", decision.filing?.ok ? "statusFiled" : "statusNotFiled", { id: decision.id }),
      );
      later(8000, () => ctx?.ui.setStatus("pi-decisions", undefined));
      // The person and the model hear once per answered form, when the last of its records has its final outcome.
      // Answers filed again at a start are told together, once, by the start itself.
      if ((item as { recovered?: boolean }).recovered || !item.decisions.every((d) => d.filing)) return;
      tellNotices(item.decisions.filter((d) => d.op !== "interpret"));
      const failed = item.decisions.filter((d) => d.filing && !d.filing.ok);
      if (failed.length) tellNotFiled(failed.map((d) => ({ id: d.id, error: String(d.filing.error) })));
    },
  });

  /** Tells the model now what the program that saved a record says about it, such as that it has no project yet. */
  function tellNotices(decisions: { id: string; filing: { ok: boolean; notice?: string } | null }[]) {
    const told = decisions.filter((d) => d.filing?.ok && d.filing.notice);
    if (told.length === 0) return;
    const list = told.map((d) => `${d.id}: ${d.filing?.notice}`).join("\n");
    const text = agentText(told.length > 1 ? "filedMany" : "filedOne") + agentText("backendSays", { list });
    toModel("notice", "pi-decisions-notice", text, {
      decisionIds: told.map((d) => d.id),
    });
  }

  /** One notice, after the retries, for the records of one form that still were not filed. */
  function tellNotFiled(failed: { id: string; error: string }[], tellModel = true) {
    if (!alive || failed.length === 0) return;
    const list = failed.map((f) => `${f.id}: ${f.error}`).join("\n");
    ctx?.ui.notify(
      msg("pi", failed.length === 1 ? "notFiledOne" : "notFiledMany", {
        count: failed.length,
        list,
        hint: RETRY_HINT,
      }),
      "error",
    );
    if (!tellModel) return;
    // The model learns of the failure on its next ordinary turn, without being woken for it.
    pi.sendMessage(
      {
        customType: "pi-decisions-not-filed",
        content: agentText("notFiledAfterRetrying", { list }),
        display: false,
      },
      { deliverAs: "nextTurn" },
    );
  }

  /** Show an info notice: in the terminal UI as an info strip or card entry; elsewhere via Pi's notify. */
  function tellInfo(context: ExtensionContext | undefined, text: string) {
    if (!context) return;
    if (context.mode === "tui") {
      try {
        pi.appendEntry(INFO_ENTRY, { text });
        return;
      } catch {
        // fall back to notify if the session entry cannot be appended
      }
    }
    context.ui.notify(text, "info");
  }

  /**
   * The set-aside line's rows: it names the form Alt+D or a click brings back, the one set aside most recently. A click
   * is named only where clicks reach Pi, in its fullscreen mode. Above an open panel (`overPanel`) Alt+D, a click on
   * the line and /question act on that panel, so the line names no way back there.
   */
  function asideRows(theme: Parameters<typeof asideLine>[0], width: number, tui: unknown, overPanel = false): string[] {
    const held = aside.at(-1)?.form;
    if (!held) return [];
    return asideLine(
      theme,
      held.questions.length === 1
        ? held.questions[0].text
        : msg("card", "decisionsCount", { count: held.questions.length }),
      width,
      {
        waiting: aside.length - 1,
        outputPad: outputPad(),
        clicks: (tui as Record<symbol, unknown> | undefined)?.[VIEWPORT_MARK] === true,
        overPanel,
      },
    );
  }
  /** Redraws the open panel, which draws the set-aside line above itself. */
  let redrawOpenPanel: (() => void) | undefined;

  /**
   * Shows the set-aside line, or takes it away when nothing is set aside. While a panel is open the line is drawn by
   * that panel, above it, in the package's one widget, so the line stays on screen and above the panel.
   */
  function showAside() {
    if (panelOpen) {
      redrawOpenPanel?.();
      return;
    }
    if (!aside[0]) {
      ctx?.ui.setWidget("pi-decisions", undefined);
      return;
    }
    ctx?.ui.setWidget("pi-decisions", (tui, theme) => ({
      render: (width: number) => asideRows(theme, width, tui),
      invalidate: () => {},
      // In Pi's fullscreen mode a click reaches the line: clicking it brings the decision back.
      handleMouse: (event: { type: string; button: string }) => {
        if (!isClick(event)) return undefined;
        bringBackAside();
        return { handled: true };
      },
    }));
  }

  /**
   * Where each form set aside by Explain stands. "held": the skill command was chosen while Pi compacted and took no
   * prompt, and is not sent yet (`skillExplainsHeld`); no turn can be the explaining one. "explaining": the request is
   * sent and the turn that read it has not ended. It is unread while the session does not hold it: a message until Pi
   * writes the custom message with its `messageId`, a skill command until Pi writes a user message that ends with its
   * `skill.text` after entry `skill.after`. A turn that ends while it is unread was not the explaining turn.
   * "returning": the explaining turn ended normally and the form comes back once no panel is on screen or waiting its
   * turn. A form with no entry is not coming back by itself: never explained, brought back, answered or stopped.
   */
  const explainedForms = new Map<
    string,
    { stage: "held" | "explaining" | "returning"; messageId?: string; skill?: { text: string; after: number } }
  >();

  type ExplainEvent =
    | { kind: "skill held"; formId: string }
    | { kind: "skill sent"; formId: string; text: string; after: number }
    | { kind: "message sent"; formId: string; messageId: string | undefined; held: boolean }
    | { kind: "turn ended"; aborted: boolean }
    | { kind: "panel ended" }
    | { kind: "left aside"; formId: string }
    | { kind: "reset" };

  /** Whether the explaining turn has not read this form's request yet. */
  function unread(entry: { messageId?: string; skill?: { text: string; after: number } }) {
    if (entry.messageId !== undefined) return !readByModel(entry.messageId);
    if (entry.skill) return !promptRead(entry.skill.text, entry.skill.after);
    return false;
  }

  /** Every change of an explained form's stage, in one place; then brings back the form whose time has come. */
  function onExplain(event: ExplainEvent) {
    switch (event.kind) {
      // The built-in request went: without the skill, or in place of a held skill command Pi refused. A held form whose
      // stage a stop cleared meanwhile stays on its line, and so does a form whose request could not be sent at all.
      case "message sent":
        if (event.messageId === undefined) explainedForms.delete(event.formId);
        else if (!event.held || explainedForms.get(event.formId)?.stage === "held")
          explainedForms.set(event.formId, { stage: "explaining", messageId: event.messageId });
        return;
      case "skill held":
        explainedForms.set(event.formId, { stage: "held" });
        return;
      // The held command went to Pi. A form whose stage was cleared meanwhile, by a stop, stays on its line.
      case "skill sent": {
        const entry = explainedForms.get(event.formId);
        if (entry?.stage === "held") entry.stage = "explaining";
        if (entry?.stage === "explaining") entry.skill = { text: event.text, after: event.after };
        return;
      }
      // Brought back by Option+D, a click, /question or its return, or answered with /answer: it is the person's now,
      // and a skill command still held for it, which says the question stays set aside, is dropped.
      case "left aside":
        explainedForms.delete(event.formId);
        dropHeldSkillExplain(event.formId);
        return;
      case "reset":
        explainedForms.clear();
        return;
      // A stop is the person's: every explained form stays on its line until they bring it back.
      case "turn ended":
        if (event.aborted) {
          explainedForms.clear();
          return;
        }
        for (const entry of explainedForms.values()) {
          if (entry.stage === "explaining" && !unread(entry)) entry.stage = "returning";
        }
        break;
      case "panel ended":
        break;
    }
    // One comes back at a time, the one explained first. Its panel opens only after this turn of the event loop, so
    // the others keep their stage and come back, one by one, each time a panel closes without the person typing.
    if (panelOpen || desk.waiting > 0) return;
    for (const [formId, entry] of [...explainedForms]) {
      if (entry.stage !== "returning") continue;
      explainedForms.delete(formId);
      if (isAside(formId) && settleAside(formId, null)) return;
    }
  }

  /** Whether Pi found a skill by this name. */
  function hasSkill(name: string) {
    try {
      return pi.getCommands().some((c) => c.source === "skill" && c.name === `skill:${name}`);
    } catch {
      return false;
    }
  }

  /**
   * Skill commands for Explain chosen while Pi compacted and took no prompt, with the form each is for and the request
   * after the command; each goes when that work ends, unless its form left the set-aside line first.
   */
  const skillExplainsHeld: { formId: string; command: string; text: string }[] = [];

  function dropHeldSkillExplain(formId: string) {
    for (let i = skillExplainsHeld.length - 1; i >= 0; i--) {
      if (skillExplainsHeld[i].formId === formId) skillExplainsHeld.splice(i, 1);
    }
  }

  /** How many entries the session holds, so a prompt sent now is looked for only after them. */
  function entryCount() {
    try {
      return ctx?.sessionManager.getEntries().length ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * Whether Pi has written a user message ending with `text` after entry `after`: a turn read the prompt. Pi writes a
   * skill command as the skill's text followed by what came after the command's name.
   */
  function promptRead(text: string, after: number) {
    const wanted = text.trim();
    try {
      return (ctx?.sessionManager.getEntries() ?? []).slice(after).some((e) => {
        const message = (e as { type: string; message?: { role?: string; content?: unknown } }).message;
        if (e.type !== "message" || message?.role !== "user") return false;
        const content = message.content;
        const said =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content.map((part) => (part?.type === "text" ? String(part.text) : "")).join("")
              : "";
        return said.trimEnd().endsWith(wanted);
      });
    } catch {
      return false;
    }
  }

  /**
   * Sends a skill command now: a turn when idle, a steering message in a turn. Returns the number of entries the
   * session held before it was sent, or false while Pi is busy with no turn.
   */
  function sendSkillCommand(command: string): number | false {
    if (!ctx || gate.shut) return false;
    const idle = ctx.isIdle();
    if (!idle && ctx.signal === undefined) {
      gate.busy();
      return false;
    }
    const after = entryCount();
    pi.sendUserMessage(
      command,
      idle ? { expandPromptTemplates: true } : { expandPromptTemplates: true, deliverAs: "steer" },
    );
    return after;
  }

  /** Sends the skill commands held during a compaction or a tree summary, once Pi takes a prompt again. */
  function sendHeldSkillExplains() {
    while (skillExplainsHeld.length > 0) {
      const held = skillExplainsHeld[0];
      let after: number | false;
      try {
        after = sendSkillCommand(held.command);
      } catch {
        // Pi refused the command: this one goes as the built-in request, and the ones behind it still go.
        skillExplainsHeld.shift();
        explainWithMessage(held.formId, held.text, true);
        continue;
      }
      if (after === false) return;
      skillExplainsHeld.shift();
      onExplain({ kind: "skill sent", formId: held.formId, text: held.text, after });
    }
  }

  /**
   * Explain: asks the agent to explain the question again. With the wait-what skill, Pi's own skill command loads it,
   * the instruction after it; an extension may send a skill command through sendUserMessage with
   * expandPromptTemplates, and Pi expands any loaded skill, even one hidden from the model. While Pi compacts and takes
   * no prompt, the skill command is held and sent when the compaction ends. Without the skill, the instruction goes as a
   * message that wakes the agent.
   */
  function explain(form: Form, page: number) {
    if (!alive || !ctx) return;
    const text = explainText(form, page);
    if (hasSkill(EXPLAIN_SKILL)) {
      dropHeldSkillExplain(form.id);
      onExplain({ kind: "skill held", formId: form.id });
      skillExplainsHeld.push({ formId: form.id, command: `/skill:${EXPLAIN_SKILL} ${text}`, text });
      sendHeldSkillExplains();
      return;
    }
    explainWithMessage(form.id, text, false);
  }

  /**
   * Sends the built-in Explain request as a message: without the skill, or when the skill command could not be sent.
   * When the message cannot be sent either, the question stays on its line and the person is told.
   */
  function explainWithMessage(formId: string, text: string, held: boolean) {
    const messageId = toModel("explain", "pi-decisions-explain", text, { formId });
    onExplain({ kind: "message sent", formId, messageId, held });
    if (messageId !== undefined) return;
    try {
      ctx?.ui.notify(msg("pi", "explainNotSent"), "warning");
    } catch {
      // a replaced session: nothing is left to tell through
    }
  }

  /**
   * Alt+D and a click on the reminder line: the panel set aside most recently comes back as it was left. The person
   * acted on the panel, so it takes Pi's focus even from another component.
   */
  function bringBackAside() {
    const held = aside.at(-1);
    if (!held || panelOpen) return;
    askedFor.add(held.form.id);
    settleAside(held.form.id, null);
  }
  /** Forms the person brought back with Alt+D or a click on their line, until their panel opens. */
  const askedFor = new Set<string>();

  /** Ends a form set aside with `result`, or brings its panel back when `result` is null. */
  function settleAside(formId: string, result: FormResult | null) {
    const at = aside.findIndex((a) => a.form.id === formId);
    if (at < 0) return false;
    const [entry] = aside.splice(at, 1);
    if (entry.form.settleBySession && result?.kind === "submitted") ownerFinishing.add(formId);
    onExplain({ kind: "left aside", formId });
    try {
      showAside();
    } finally {
      entry.settle(result);
    }
    return true;
  }

  type Candidate = { form: Form; unanswered: number[] };

  /** The answers already filed for a form's questions, for "already answered". */
  function filedAnswers(form: Form) {
    return form.questions
      .map((q, i) => {
        const a = desk.answerOf(form as never, i);
        const words = a ? (Array.isArray(a.answer) ? a.answer.join(", ") : a.answer) : "";
        return a ? `"${q.text}": ${JSON.stringify(words)} (${a.id})` : null;
      })
      .filter(Boolean)
      .join("; ");
  }

  /**
   * Brings back a question's panel, with its options, for its unanswered questions: a form set aside comes back as it
   * was left; a form whose panel closed shows again with only the questions still unanswered.
   */
  function openQuestion(context: ExtensionContext, c: Candidate) {
    const settled = desk.settled.get(c.form.id);
    if (settled) {
      tellInfo(context, closedHow(settled, plain(settled.reference).text));
      return;
    }
    if (c.unanswered.length === 0) {
      tellInfo(context, msg("pi", "alreadyAnswered", { answers: filedAnswers(c.form) }));
      return;
    }
    if (settleAside(c.form.id, null)) return;
    reask(c.form, c.unanswered);
  }

  /** Shows a form's panel again for the questions given, and sends the model what the person answers there. */
  function reask(form: Form, unanswered: number[]) {
    desk
      .reask(form as never, unanswered)
      .then(({ item, indexes, answers }) => {
        if (!alive || !item) return;
        const ids = item.decisions.map((d) => d.id);
        toModel("answer", "pi-decisions-answer", lateAnswerText(form, indexes, answers as Answer[], ids), {
          formId: form.id,
          decisionIds: ids,
        });
      })
      .catch(() => {});
  }

  /** What /answer files for a form with one question left: the person's words, and the note typed in its panel. */
  function answeredInWords(form: Form, question: string, words: string, state: PanelState | undefined): FormResult {
    const answers = form.questions.map(
      (q, i): Answer =>
        q.id === question
          ? { questionId: q.id, kind: "typed", answer: words, note: state?.items[i]?.note.trim() ?? "" }
          : { questionId: q.id, kind: "none", answer: null, note: "" },
    );
    return { kind: "submitted", answers };
  }

  /** /question with no number: the panel on screen, otherwise the last question's. */
  function openLast(context: ExtensionContext) {
    if (openPanel) return openPanel.toPanel();
    const last = desk.lastQuestion(isAside);
    if (!last) tellInfo(context, msg("pi", "noQuestionWaiting"));
    else openQuestion(context, last as Candidate);
  }

  /**
   * Messages to the model not yet read by it, by delivery id. Each is kept in the session (OUTBOX_ENTRY) until Pi writes
   * it into the session as a custom message, which happens when the model reads it, so a reload or restart sends again
   * what was never read, and nothing read is sent twice. `sent` says whether it is with Pi now.
   */
  const outbox = new Map<string, { message: Outgoing; sent: boolean }>();
  /** Shut while Pi compacts and until it takes messages again (lib/compaction-gate.mjs); opening sends what waited. */
  const gate = new CompactionGate({
    isIdle: () => Boolean(ctx?.isIdle()),
    release: () => {
      if (!alive) return;
      flushOutbox();
      sendHeldSkillExplains();
    },
    // Pi stayed busy past the gate's ceiling: what it holds goes at the next turn end or session start.
    onLimit: () => {
      const held = [...outbox.values()].some((item) => !item.sent) || skillExplainsHeld.length > 0;
      if (!alive || !held) return;
      try {
        ctx?.ui.notify(msg("pi", "answerWaiting", { duration: minutes(gate.limitMs) }), "warning");
      } catch {
        // a replaced session: the next instance sends what the session holds
      }
    },
    limitMs: idleLimit(),
  });
  /**
   * `afterStop` is what the person is told when the message reaches the conversation without a turn, after they stopped
   * the turn that should have read it. Each kind of message says what is true for it: an answer, a decision, a request.
   */
  type Outgoing = {
    id: string;
    customType: string;
    content: string;
    details: Record<string, unknown>;
    afterStop?: string;
  };

  /** What each kind of message tells the person when it reaches the conversation after a stop. */
  const AFTER_STOP = {
    answer: msg("pi", "answerAfterStop"),
    decision: msg("pi", "decisionAfterStop"),
    explain: msg("pi", "explainAfterStop"),
    notice: msg("pi", "noticeAfterStop"),
  } as const;

  /** Whether Pi has written the message into the session: the model has it. */
  function readByModel(id: string) {
    try {
      return (ctx?.sessionManager.getEntries() ?? []).some(
        (e) => e.type === "custom_message" && (e as { details?: { deliveryId?: string } }).details?.deliveryId === id,
      );
    } catch {
      return false;
    }
  }

  /**
   * Sends the model a message that has to reach it: an answer, a decision filed with /decide, or an Explain request.
   * `kind` names which, for what the person is told after a stop. It is kept in the outbox until the model reads it,
   * and handed to Pi by `dispatch`.
   */
  function toModel(
    kind: keyof typeof AFTER_STOP,
    customType: string,
    content: string,
    details: Record<string, unknown>,
  ) {
    if (!alive) return undefined;
    const id = `msg-${randomBytes(6).toString("hex")}`;
    const message = { id, customType, content, details: { ...details, deliveryId: id }, afterStop: AFTER_STOP[kind] };
    try {
      pi.appendEntry(OUTBOX_ENTRY, message);
    } catch {
      return undefined; // a replaced session: the next instance sends what the session holds
    }
    const item = { message, sent: false };
    outbox.set(id, item);
    dispatch(item);
    return id;
  }

  /**
   * Tells listeners in this Pi process that a steering message is waiting for the active turn, after Pi has accepted
   * it. A listener failure must not lose or duplicate the queued message.
   */
  function notifyWaiting(context: ExtensionContext) {
    try {
      const sessionId = context.sessionManager.getSessionId();
      if (typeof sessionId === "string" && sessionId) {
        pi.events.emit("session-message-waiting", { schema: "session-message-waiting.v1", sessionId });
      }
    } catch {
      // a listener failure never undoes a send that already succeeded
    }
  }

  /**
   * Hands one message to Pi in the way that wakes the agent now. Idle: it starts a turn. A turn running: a steering
   * message the turn reads before it ends, followed by `session-message-waiting` on the event bus. Busy with no turn
   * running (a compaction or a branch summary): held, because Pi would append it with no turn; it goes when that work
   * ends. After a turn the person stopped, a message that turn never read is added to the conversation without a turn:
   * the stop is the person's, and the agent reads it on its next turn. The person is told what the message was, from
   * its `afterStop`.
   */
  function dispatch(item: { message: Outgoing; sent: boolean }, { stopped = false } = {}) {
    if (!alive || !ctx) return;
    const { message } = item;
    if (readByModel(message.id)) {
      outbox.delete(message.id);
      return;
    }
    // During a compaction, and until the person's message typed during it is in, nothing goes: the gate sends it later.
    if (gate.shut) return;
    try {
      const idle = ctx.isIdle();
      if (!idle && ctx.signal === undefined) {
        gate.busy();
        return;
      }
      const quiet = idle && stopped;
      pi.sendMessage(
        { customType: message.customType, content: message.content, display: false, details: message.details },
        idle ? (quiet ? {} : { triggerTurn: true }) : { deliverAs: "steer" },
      );
      item.sent = true;
      if (!idle) notifyWaiting(ctx);
      if (quiet && message.afterStop) tellInfo(ctx, message.afterStop);
    } catch {
      // a replaced session: the next instance sends what the session holds
    }
  }

  /** Sends what is waiting: after a turn, everything the model has not read; otherwise only what was held. */
  function flushOutbox({ settled = false, aborted = false } = {}) {
    for (const item of [...outbox.values()]) {
      if (settled) dispatch(item, { stopped: aborted && item.sent });
      else if (!item.sent) dispatch(item);
    }
  }

  /**
   * Shows a form as a panel docked directly above the editor until the person answers or closes it. While it is
   * open it takes the keyboard until the person moves to the prompt, so the editor below keeps its draft.
   * Ctrl+C, Ctrl+D and mouse input still reach Pi. ↓ from the last row gives the keys to the prompt, and so does text
   * typed or pasted while choosing, which goes there whole. The panel stays drawn while the person writes and sends
   * messages, and ↑ gives it the keys back. Escape ends it as "aside", which sets the form aside, as it was left, to
   * wait to be brought back; nothing is filed or sent.
   */
  async function show(
    form: Form,
    waiting: () => number,
    turn: { give: () => void; take: () => Promise<FormResult | undefined> },
  ): Promise<FormResult> {
    for (;;) {
      if (desk.settled.has(form.id)) return { kind: "closed", answers: [] };
      if (startAside.delete(form.id)) {
        // A form set aside gives up its turn on the screen, so the next panel shows.
        turn.give();
        const settled = await new Promise<FormResult | null>((resolve) => {
          aside.push({ form, settle: resolve });
          showAside();
        });
        if (settled) return settled;
      }
      if (!alive) return new Promise<FormResult>(() => {});
      // One panel on screen at a time: the Desk's queue gives this panel its turn after the one on screen.
      const early = await turn.take();
      if (desk.settled.has(form.id)) return { kind: "closed", answers: [] };
      if (early) {
        states.delete(form.id);
        return early;
      }
      const current = ctx;
      if (!alive) return new Promise<FormResult>(() => {});
      if (current?.mode !== "tui") return { kind: "closed", answers: [] };
      let state = states.get(form.id) ?? startState(form);
      panelOpen = true;
      keepOpenPanel = () => keepPanel(form.id, state);
      const result = await new Promise<FormResult>((resolve) => {
        let redraw = () => {};
        /**
         * Where the keys are (lib/panel-focus.mjs). In Pi's fullscreen mode they follow Pi's focus: the panel takes it
         * when it opens from Pi's prompt, ↓ from its last row gives it back to the prompt, a left click on the prompt
         * gives it to Pi's editor, and another component that takes Pi's focus has the keys until it gives it back.
         */
        const focus = new PanelFocus({ changed: () => redraw() });
        focus.asked = askedFor.delete(form.id);
        const toPrompt = () => {
          focus.toPrompt();
          redraw();
        };
        const toPanel = () => {
          focus.take();
          redraw();
        };
        let maxScroll = 0;
        let pageStep = 8;
        // Setting the widget now puts it below every widget already above the editor, nearest the editor.
        current.ui.setWidget("pi-decisions", (tui, theme) => {
          redraw = () => tui.requestRender();
          let rowAt: Record<number, number> = {};
          // The set-aside line's rows above the panel, so a click's row is counted from the panel's own top.
          let above = 0;
          redrawOpenPanel = redraw;
          const component = {
            // In Pi's fullscreen mode, PageUp and PageDown scroll a panel that overflows; when the whole panel fits,
            // they scroll the conversation above it as usual.
            get capturesViewportInput() {
              return maxScroll > 0;
            },
            render: (width: number) => {
              const line = asideRows(theme, width, tui, true);
              const height = panelHeight(tui, component, width);
              const maxRows = height === undefined ? undefined : Math.max(1, height - line.length);
              const lines = questionCard(theme, form, state, width, {
                waiting: waiting(),
                outputPad: outputPad(),
                keys: focus.hasKeys,
                maxRows,
              });
              rowAt = lines.rowAt;
              above = line.length;
              maxScroll = lines.maxScroll;
              pageStep = lines.pageStep;
              if (state.scroll !== lines.scroll) {
                state = { ...state, scroll: lines.scroll };
                states.set(form.id, state);
              }
              return [...line, ...lines];
            },
            invalidate: () => {},
            // In Pi's fullscreen mode a click reaches the panel. A left press anywhere on it gives it the keys, whatever
            // follows; on a row it selects that row. A press on the set-aside line above it selects nothing and gives
            // the open panel the keys, as Alt+D does while this panel is open. Turning the mouse wheel over a tall panel
            // scrolls it without moving focus; when the panel fits whole, the wheel scrolls the conversation.
            handleMouse: (event: { type: string; button: string; y: number; wheelDelta?: number }) => {
              if (event.type === "wheel") {
                if (maxScroll <= 0 || !event.wheelDelta) return undefined;
                const scroll = Math.min(maxScroll, Math.max(0, (state.scroll ?? 0) + event.wheelDelta));
                state = { ...state, scroll, follow: false };
                states.set(form.id, state);
                redraw();
                return { handled: true };
              }
              if (!isClick(event)) return undefined;
              focus.pressed();
              // Pi sends a press and a click for one gesture. The press alone marks a multi-select choice.
              state = clickRow(form, state, rowAt, event.y - above, event.type === "press");
              states.set(form.id, state);
              redraw();
              return { handled: true, focus: true };
            },
          };
          focus.mount(component, tui);
          return component;
        });
        /** Takes the panel off the screen and ends it with `result`. */
        const end = (result: FormResult) => {
          if (form.settleBySession && (result.kind === "submitted" || result.kind === "chat"))
            ownerFinishing.add(form.id);
          keepOpenPanel = undefined;
          redrawOpenPanel = undefined;
          openPanel = undefined;
          releasePanelFocus = undefined;
          panelOpen = false;
          held = "";
          try {
            stop();
            focus.end();
            current.ui.setWidget("pi-decisions", undefined);
            showAside();
            onExplain({ kind: "panel ended" });
          } finally {
            resolve(result);
          }
        };
        releasePanelFocus = () => focus.end();
        /** Applies keys to the panel; true when they ended it. */
        const apply = (keys: string[]) => {
          for (const key of keys) {
            const next = press(form, state, key, { ...LIMITS, pageStep, maxScroll });
            state = next.state;
            states.set(form.id, state);
            if (next.result) {
              end(next.result as FormResult);
              return true;
            }
            if (next.toPrompt) {
              toPrompt();
              break;
            }
          }
          redraw();
          return false;
        };
        /** Whether the prompt's draft is on one line, so its cursor is on its first line: Pi tells no cursor row. */
        const promptOnOneLine = () => {
          try {
            return !current.ui.getEditorText().includes("\n");
          } catch {
            return true;
          }
        };
        /**
         * Input while Pi's prompt has the keys. Everything goes to Pi, except ↑ from a draft of one line and Option+D,
         * which give the panel the keys back. While Pi shows its list of completions, ↑ moves in that list.
         */
        const inPrompt = (data: string) => {
          if (isKeyRelease(data)) return undefined;
          if (matchesKey(data, REOPEN_KEY) || (matchesKey(data, Key.up) && promptOnOneLine() && !focus.completing)) {
            toPanel();
            return { consume: true as const };
          }
          return undefined;
        };
        // Digits and spaces that arrived in this turn of the event loop while choosing. Pi's input buffer hands text
        // from one read to the listeners one character per call, all in one turn, so one of them is a key pressed on
        // its own, and more are pasted or fast-typed text, which goes to Pi's prompt.
        let held = "";
        /** Moves the keys to the prompt, and types there what was held, ahead of what follows it. */
        const leaveWith = (text: string) => {
          toPrompt();
          if (text && !focus.type(text)) current.ui.pasteToEditor(text);
        };
        const flushHeld = () => {
          const text = held;
          held = "";
          if (!text) return false;
          if (text.length === 1) return apply([text === " " ? "space" : text]);
          leaveWith(text);
          return false;
        };
        const stop = current.ui.onTerminalInput((data) => {
          if (passesThrough(data)) return undefined;
          // Keys go where Pi's focus is: the panel, Pi's prompt, or another component, which gets them untouched.
          const at = focus.where();
          if (at === "prompt") return inPrompt(data);
          if (at === "other") return undefined;
          // A key's release report is not a key: with the Kitty protocol's event types one press sends a press and
          // a release, and both match the key. The panel keeps the release, so the editor never sees it either.
          if (isKeyRelease(data)) return { consume: true };
          const choosing = !takesText(form, state);
          // Text that is no panel key is for the prompt, where the person means it. The keys go there with it, so the
          // rest of the sentence follows and Enter sends it. What this read held before it goes first.
          const typed = choosing ? typedCharacter(data) : undefined;
          if (choosing && (PASTE.test(data) || (typed !== undefined && !PANEL_CHARACTER.test(typed)))) {
            const before = held;
            held = "";
            leaveWith(before);
            return undefined;
          }
          if (typed !== undefined) {
            // A reload in this turn shuts the instance down: what it held then goes nowhere, never to the old ui.
            if (!held)
              queueMicrotask(() => {
                if (alive) flushHeld();
                else held = "";
              });
            held += typed;
            return { consume: true };
          }
          if (flushHeld()) return undefined;
          // The text held went to the prompt, so a key after it in the same read, such as Enter, is the prompt's too.
          if (focus.where() === "prompt") return inPrompt(data);
          if (maxScroll <= 0 && (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown))) return undefined;
          if (apply(keysIn(data))) keepRelease(current, data);
          return { consume: true };
        });
        openPanel = { formId: form.id, form, state: () => state, toPanel, end };
      });
      if (!alive) return new Promise<FormResult>(() => {});
      if (desk.settled.has(form.id)) return { kind: "closed", answers: [] };
      if (setsAside(result)) keepPanel(form.id, state);
      if (result.kind === "explain") explain(form, state.page);
      if (!setsAside(result)) {
        states.delete(form.id);
        return result;
      }
      turn.give();
      const settled = await new Promise<FormResult | null>((resolve) => {
        aside.push({ form, settle: resolve });
        showAside();
      });
      if (settled) {
        states.delete(form.id);
        return settled;
      }
    }
  }

  /** Listeners waiting for the release of the key that closed a panel. */
  const releaseGuards = new Set<() => void>();
  /**
   * Keeps the release report of the key that just closed the panel, so it reaches neither Pi nor the editor: Escape's
   * release must never act as Pi's Escape, which stops the turn. The guard ends at the next input, release or not.
   */
  function keepRelease(context: ExtensionContext, pressed: string) {
    const key = keyName(pressed);
    const off = context.ui.onTerminalInput((data) => {
      off();
      releaseGuards.delete(off);
      return isKeyRelease(data) && keyName(data) === key ? { consume: true } : undefined;
    });
    releaseGuards.add(off);
  }

  let settings = loadConfig();
  const told = new Set<string>();

  /** One notice per session, by its kind; the session keeps that it was told. */
  function tellOnce(kind: string, text: string) {
    if (!alive || told.has(kind)) return;
    told.add(kind);
    try {
      pi.appendEntry(TOLD_ENTRY, { told: kind });
    } catch {
      return; // one the session cannot keep is not given: every start would give it again
    }
    ctx?.ui.notify(text, "warning");
  }

  // Pi does not start when two extensions add a tool of the same name while it loads them. So the tools wait for the
  // start of the session, and a name that another package has already stays with that package.
  const tools: { name: string; register: (restored: boolean) => void }[] = [];
  const addTool: ExtensionAPI["registerTool"] = (tool) => {
    tools.push({
      name: tool.name,
      // Pi turns a late tool on, even one that the person switched off in this session. With defaultActive false, it
      // turns on a tool that the session knows only when it was on there.
      register: (restored) => pi.registerTool(restored ? { ...tool, defaultActive: false } : tool),
    });
  };
  function addTools(context: ExtensionContext, reload: boolean) {
    const waiting = tools.splice(0);
    if (waiting.length === 0) return;
    const taken = pi.getAllTools().filter((other) => waiting.some(({ name }) => name === other.name));
    const restored = restoredTools(pi, context, reload);
    const free = waiting.filter((tool) => !taken.some(({ name }) => name === tool.name));
    for (const tool of free) tool.register(restored.has(tool.name));
    const known = context.sessionManager.getBranch().flatMap(addedTools);
    const active = pi.getActiveTools();
    const first = free.map(({ name }) => name).filter((name) => active.includes(name) && !known.includes(name));
    try {
      if (first.length) pi.appendEntry(ADDED_ENTRY, { tools: first });
    } catch {
      // A session that cannot keep it starts all the same. Only a tool switched off before the first request comes back.
    }
    if (taken.length === 0) return;
    const list = (values: string[]) => [...new Set(values)].join(", ");
    context.ui.notify(
      msg("pi", "toolsTaken", {
        tools: list(taken.map(({ name }) => name)),
        from: list(taken.map(({ sourceInfo }) => cameFrom(sourceInfo))),
      }),
      "warning",
    );
  }

  let stopReopenKey: (() => void) | undefined;
  pi.on("session_start", (event, context) => {
    ctx = context;
    addTools(context, event.reason === "reload");
    cwd = context.cwd;
    // alt+d brings back a decision set aside; with none waiting, the key goes on to the editor unchanged.
    stopReopenKey?.();
    stopReopenKey =
      context.mode === "tui"
        ? context.ui.onTerminalInput((data) => {
            if (isKeyRelease(data) || !matchesKey(data, REOPEN_KEY) || aside.length === 0 || panelOpen)
              return undefined;
            bringBackAside();
            return { consume: true };
          })
        : undefined;
    const retried = desk.recover(context.sessionManager.getEntries() as never);
    // Everything filed again at this start is told once, after its retries.
    const settled = retried.map(
      (d) =>
        new Promise<void>((resolve) => {
          const wait = () => (d.filing ? resolve() : setTimeout(wait, 50));
          wait();
        }),
    );
    Promise.all(settled).then(() => {
      tellNotices(retried);
      const failed = retried.filter((d) => d.filing && !d.filing.ok);
      // Version 1.0.0's decision model filed records too, and the agent was told nothing of those.
      const byModel = (d: (typeof failed)[number]) => d.record?.front?.filed_by === "decision model";
      const list = (some: typeof failed) => some.map((d) => ({ id: d.id, error: String(d.filing.error) }));
      tellNotFiled(list(failed.filter((d) => !byModel(d))));
      tellNotFiled(list(failed.filter(byModel)), false);
    });
    reopenOpenForms(context);
    // Messages an earlier instance sent that the model never read go again, once this start is over.
    outbox.clear();
    for (const entry of context.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== OUTBOX_ENTRY) continue;
      const message = entry.data as Outgoing | undefined;
      if (message?.id && !readByModel(message.id)) outbox.set(message.id, { message, sent: false });
    }
    if (outbox.size) later(0, () => flushOutbox());
    settings = loadConfig();
    for (const problem of [settings.problem, settings.quitProblem, settings.linkProblem])
      if (problem) context.ui.notify(msg("pi", "settingsProblem", { problem }), "warning");
    if (settings.panelProblem)
      context.ui.notify(
        msg("pi", "panelProblem", { problem: settings.panelProblem, limit: settings.maxQuestionLength }),
        "warning",
      );
    // The notices this session was told already, which tellOnce does not give again.
    told.clear();
    for (const entry of context.sessionManager.getEntries()) {
      const kind =
        entry.type === "custom" && entry.customType === TOLD_ENTRY && (entry.data as { told?: string })?.told;
      if (kind) told.add(kind);
    }
    if (settings.leftover) tellOnce("not-judged", notJudged(settings.leftover));
  });

  // The moments a held message can go, and the end of a turn, when anything the turn did not read goes again.
  pi.on("agent_settled", (event) => {
    // A question set aside by Explain comes back when its explaining turn ends. Whether this turn read the request is
    // decided before the outbox sends it again, which may start the explaining turn now.
    onExplain({ kind: "turn ended", aborted: Boolean(event?.aborted) });
    flushOutbox({ settled: true, aborted: Boolean(event?.aborted) });
    gate.check();
  });
  pi.on("turn_start", () => {
    gate.runStarted();
    flushOutbox();
    sendHeldSkillExplains();
  });
  pi.on("agent_start", () => gate.runStarted());
  pi.on("message_start", (event) => gate.entered((event as { message?: unknown })?.message));
  // Pi ends a compaction or a tree summary after these events return. Each tells the gate the work ended, so the gate
  // checks on the next tick, opens if Pi is idle and sends what it held; afterBusyWork then sends anything left.
  const afterBusyWork = () => {
    flushOutbox();
    sendHeldSkillExplains();
  };
  // Every compaction, automatic or not, shuts the gate until it has ended and Pi takes messages again.
  pi.on("session_before_compact", () => {
    gate.started();
  });
  pi.on("session_compact", () => {
    gate.ended();
    later(0, afterBusyWork);
  });
  pi.on("session_compact_failed", () => {
    gate.ended();
    later(0, afterBusyWork);
  });
  // During a branch summary dispatch and sendSkillCommand found Pi busy with no turn and shut the gate (gate.busy).
  pi.on("session_tree", () => {
    gate.ended();
    later(0, afterBusyWork);
  });

  // A quit waits, up to quitWaitMs, for every save; a reload or a switch does not wait.
  pi.on("session_shutdown", (event) => {
    const quitting = (event as { reason?: string } | undefined)?.reason === "quit";
    const waiting = quitting ? savesEnded(settings.quitWaitMs) : undefined;
    if (waiting) return waiting.then(shutDown);
    shutDown();
  });

  function shutDown() {
    keepOpenPanel?.();
    keepOpenPanel = undefined;
    gate.stop();
    alive = false;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    stopReopenKey?.();
    stopReopenKey = undefined;
    onExplain({ kind: "reset" });
    skillExplainsHeld.length = 0;
    // The open panel's widget goes with this instance: Pi's focus goes back to the prompt.
    releasePanelFocus?.();
    releasePanelFocus = undefined;
    openPanel = undefined;
    ownerFinishing.clear();
    for (const off of releaseGuards) off();
    releaseGuards.clear();
    aside.length = 0;
    panelOpen = false;
  }

  /** Hands the answers to the model when they come, as a message that wakes it (`toModel`). */
  function deliver(form: Form, formId: string, done: Promise<{ decisions: { id: string }[]; result: unknown }>) {
    done
      .then((item) => {
        if (!alive || desk.settled.has(formId)) return;
        const ids = item.decisions.map((d) => d.id);
        toModel("answer", "pi-decisions-answer", answerText(form, item.result as never, ids), {
          formId,
          decisionIds: ids,
        });
      })
      .catch(() => {});
  }

  /** The last place the session kept for a form's panel, when it still fits the form. */
  function keptPanel(context: ExtensionContext, form: Form) {
    let last: unknown;
    for (const entry of context.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== PANEL_ENTRY) continue;
      const data = entry.data as { formId?: string; state?: unknown } | undefined;
      if (data?.formId === form.id) last = data.state;
    }
    return last === undefined ? undefined : keptState(form, last);
  }

  /**
   * Shows again, set aside, every question still open when the last instance stopped, each in the place the session
   * kept for its panel. A question is still open when the person's last act on it left it open: a question asked and
   * not answered, or one brought back with /question whose panel was set aside or on screen then (`reopenedAtStop`).
   * An earlier outcome, such as "Chat about this instead" before it was brought back, does not keep it closed.
   */
  function reopenOpenForms(context: ExtensionContext) {
    if (context.mode !== "tui") return;
    for (const entry of context.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== OPEN_ENTRY) continue;
      const data = entry.data as { form?: Form; requestId?: string } | undefined;
      const form = data?.form;
      if (!form?.id || desk.answered.has(form.id) || desk.settled.has(form.id) || desk.open.has(form.id)) continue;
      const kept = keptPanel(context, form);
      if (kept) states.set(form.id, kept);
      startAside.add(form.id);
      const asked = desk.ask(form);
      if (asked.status === "answered-before" || asked.status === "closed") {
        startAside.delete(form.id);
        continue;
      }
      // Another package's question answers on the bus; the model's own answers reach the model.
      if (data?.requestId) answerOnBus(data.requestId, asked.formId, asked.done);
      else deliver(form, asked.formId, asked.done);
    }
    for (const { form, indexes } of desk.reopenedAtStop(context.sessionManager.getEntries() as never) as {
      form: Form;
      indexes: number[];
    }[]) {
      const view = { ...form, questions: indexes.map((i) => form.questions[i]) };
      const kept = keptPanel(context, view);
      if (kept) states.set(form.id, kept);
      startAside.add(form.id);
      reask(form, indexes);
    }
  }

  // A message the person typed during a compaction goes before anything the gate holds.
  pi.on("input", (event) => {
    if (event.source === "interactive") gate.input(event.text);
    return { action: "continue" };
  });

  pi.registerCommand(registeredName("/question"), {
    description: describe("/question"),
    handler: async (args, context) => {
      // A number, with any spaces around it; the words of /answer and /decide are the ones kept exactly.
      const said = String(args ?? "").trim();
      if (!said) return openLast(context);
      const n = /^[0-9]+$/.test(said) ? Number(said) : Number.NaN;
      const waiting = desk.waitingQuestions(isAside) as Candidate[];
      if (!Number.isInteger(n) || n < 1 || n > waiting.length) {
        tellInfo(context, msg("pi", "noSuchQuestion", { n: said }));
        return;
      }
      // The panel on screen is set aside once the question waits right behind it.
      const onScreen = openPanel;
      if (onScreen)
        desk.goNext(waiting[n - 1].form.id, () => {
          if (openPanel === onScreen) onScreen.end({ kind: "aside", answers: [] });
        });
      openQuestion(context, waiting[n - 1]);
    },
  });

  pi.registerCommand(registeredName("/answer TEXT"), {
    description: describe("/answer TEXT"),
    handler: async (args, context) => {
      const words = wordsOf(args);
      if (!words) {
        tellInfo(context, msg("pi", "answerNeedsWords"));
        return;
      }
      // With a panel on screen, its question is the one the person sees and answers.
      if (openPanel) {
        const { form, state, end, toPanel } = openPanel;
        if (form.questions.length > 1) {
          tellInfo(context, msg("pi", "severalUnanswered", { count: form.questions.length }));
          toPanel();
        } else end(answeredInWords(form, form.questions[0].id, words, state()));
        return;
      }
      const target = desk.answerTarget(isAside);
      if (target.kind === "none") {
        tellInfo(context, msg("pi", "noQuestionForAnswer"));
        return;
      }
      const last = target.last as Candidate;
      if (target.kind === "closed") {
        tellInfo(context, closedHow(target.settlement, plain(target.settlement.reference).text));
        return;
      }
      if (target.kind === "answered") {
        tellInfo(context, msg("pi", "lastAlreadyAnswered", { answers: filedAnswers(last.form) }));
        return;
      }
      if (target.kind === "several") {
        tellInfo(context, msg("pi", "severalUnanswered", { count: last.unanswered.length }));
        openQuestion(context, last);
        return;
      }
      const index = last.unanswered[0];
      const question = last.form.questions[index];
      const typed: Answer = { questionId: question.id, kind: "typed", answer: words, note: "" };
      // A form set aside is still waiting: it ends with this answer, which reaches whoever asked as a panel answer does.
      // The words replace any answer the panel held for the question; a note typed there is kept, as the panel keeps it.
      const held = aside.find((a) => a.form.id === last.form.id);
      if (held) {
        settleAside(last.form.id, answeredInWords(held.form, question.id, words, states.get(held.form.id)));
        return;
      }
      const item = desk.answerLate(last.form as never, [index], [typed]);
      const ids = item.decisions.map((d) => d.id);
      toModel("answer", "pi-decisions-answer", lateAnswerText(last.form, [index], [typed], ids), {
        formId: last.form.id,
        decisionIds: ids,
      });
    },
  });

  pi.registerCommand(registeredName("/decide TEXT"), {
    description: describe("/decide TEXT"),
    handler: async (args, context) => {
      const words = wordsOf(args);
      if (!words) {
        tellInfo(context, msg("pi", "decideNeedsWords"));
        return;
      }
      const title = words.split(/\r?\n/).find((line) => line.trim()) ?? words;
      const item = desk.submit(null, {
        kind: "submitted",
        answers: [],
        typed: { answer: words, title },
        volunteered: true,
        source: { command: "/decide" },
      });
      const id = item.decisions[0]?.id;
      toModel("decision", "pi-decisions-decide", decideText(words, id, loadConfig().linkCommand), {
        decisionIds: id ? [id] : [],
      });
    },
  });

  pi.registerEntryRenderer(ANSWER_ENTRY, (entry, options, theme) => {
    const data = entry.data as
      | {
          form: Form | null;
          result: FormResult;
          typed: string | null;
          volunteered?: boolean;
          judged?: { model: string; probability: number } | null;
          only?: number[] | null;
          decisions: { id: string; questionId: string | null }[];
        }
      | undefined;
    if (!data) return undefined;
    // Pi's host for an entry renderer toggles nothing on a click, so the card opens and closes on a left click
    // itself. What the click chose is kept by entry, so it survives Pi rebuilding the card, until Ctrl+O changes
    // every card's state.
    const id = String(entry.id ?? "");
    const isOpen = () => {
      const chosen = clickedOpen.get(id);
      return chosen && chosen.global === options.expanded ? chosen.open : options.expanded;
    };
    const toggle = (event: { type: string; button: string }) => {
      if (event.type !== "click" || event.button !== "left") return undefined;
      clickedOpen.set(id, { open: !isOpen(), global: options.expanded });
      return { handled: true as const };
    };
    // The filing state is read at each draw, so the card changes from "Filing" to the receipt when the save ends.
    return card(toggle, (width) => {
      const filingFor = (questionId: string | null) => {
        const d = data.decisions.find((x) => x.questionId === questionId);
        return d ? (desk.byDecision.get(d.id)?.filing ?? null) : null;
      };
      // A late answer's card shows only the questions it answered.
      const questions = data.form
        ? data.form.questions
            .map((q, i) => ({
              text: q.text,
              kind: data.result.answers[i]?.kind ?? "none",
              answer: data.result.answers[i]?.answer ?? null,
              note: data.result.answers[i]?.note ?? "",
              filing: filingFor(q.id),
              shown: !data.only || data.only.includes(i),
            }))
            .filter((q) => q.shown)
        : [
            {
              text: data.judged
                ? msg("pi", "cardJudged", { probability: data.judged.probability.toFixed(2) })
                : data.volunteered
                  ? msg("pi", "cardDecide")
                  : msg("pi", "cardTyped"),
              kind: "typed",
              answer: data.typed ?? "",
              note: "",
              filing: filingFor(null),
            },
          ];
      return answerCard(
        theme,
        { kind: data.form ? data.result.kind : "submitted", context: data.form?.context ?? "", questions },
        width,
        isOpen(),
        outputPad(),
      );
    });
  });
  pi.registerEntryRenderer(SETTLED_ENTRY, (entry, _options, theme) => {
    const settled = entry.data as import("../lib/desk.mjs").Settlement | undefined;
    if (!settled) return undefined;
    return card(
      () => undefined,
      (width) => settledCard(theme, settled, width, outputPad()),
    );
  });
  pi.registerEntryRenderer(INFO_ENTRY, (entry, options, theme) => {
    const data = entry.data as { text?: string } | undefined;
    if (!data || typeof data.text !== "string") return undefined;
    const id = String(entry.id ?? "");
    const isOpen = () => {
      const chosen = clickedOpen.get(id);
      return chosen && chosen.global === options.expanded ? chosen.open : options.expanded;
    };
    const toggle = (event: { type: string; button: string }) => {
      if (event.type !== "click" || event.button !== "left") return undefined;
      clickedOpen.set(id, { open: !isOpen(), global: options.expanded });
      return { handled: true as const };
    };
    return card(toggle, (width) => renderInfoStrip(theme, data.text as string, width, isOpen(), outputPad()));
  });

  addTool({
    name: "decision_ask",
    exposure: "model-only",
    label: "Ask the person",
    description:
      "Ask the person at the keyboard one to four questions that need their decision, each with two to four options and the one you recommend. The tool returns at once with the form open in a panel. Each answer arrives later as a message, exactly as the person picked or typed it, and is filed as a decision record.",
    promptGuidelines: [
      "decision_ask returns at once and its result never holds the answer. After asking, go on with work that does not depend on the answer; when nothing can go on without it, end your turn. The answer arrives as a message, and starts a new turn if you are idle.",
      "Act on a decision asked with decision_ask only once its answer message has arrived.",
      "A request the person made is already permission for exactly what it names, also when it is to happen later. Use decision_ask when something is unclear or has changed since. When it names only a part, such as drafting a message, do that part and ask in your answer whether to do the rest.",
      agentText("askProject"),
      agentText("askChanges"),
      "Write questions, context and options in plain words, using short active sentences with one thought each. Make each question self-contained and put supporting facts and the recommendation's reason in context. Say in each option's description what it changes in practice. Explain unfamiliar terms. Omit internal identifiers the person cannot use, filler, vague claims, boilerplate, em dashes, semicolon chains and slash-joined words.",
    ],
    parameters: AskParams,
    prepareArguments: (args) => askArguments(args) as Static<typeof AskParams>,
    executionMode: "sequential",
    renderShell: "self",
    async execute(toolCallId, params, signal, _onUpdate, context) {
      ctx = context;
      if (signal?.aborted)
        return {
          content: [{ type: "text", text: agentText("askStopped") }],
          details: { asked: false },
        };
      if (context.mode !== "tui")
        return {
          content: [{ type: "text", text: agentText("askTerminalOnly") }],
          details: { asked: false },
        };
      const checked = checkForm({ ...askArguments(params), from: "model", callId: toolCallId }, formLimits());
      if (!checked.ok)
        return {
          content: [{ type: "text", text: agentText("askRefused", { reason: checked.reason }) }],
          details: { asked: false },
        };
      // The session entry that holds this tool call, for the record's provenance.
      const form = { ...checked.form, entryId: context.sessionManager.getLeafId?.() ?? null };
      // The open form is kept in the session before its panel gets a turn, so it survives a reload, a restart or a
      // resume until it is answered, and a form the session cannot keep leaves no panel behind.
      let asked: ReturnType<Desk["ask"]>;
      try {
        asked = desk.ask(form, (kept) => pi.appendEntry(OPEN_ENTRY, { form: kept, toolCallId }));
      } catch {
        const reason = agentText("packageFormNotKept");
        return { content: [{ type: "text", text: agentText("askNotKept", { reason }) }], details: { asked: false } };
      }
      if (asked.status === "closed") {
        return {
          content: [{ type: "text", text: closedHow(asked.settlement) }],
          details: { asked: false, formId: asked.formId, closed: true },
        };
      }
      if (asked.status === "answered-before") {
        const item = asked.answered;
        const ids = item.decisions.map((d) => d.id);
        return {
          content: [
            {
              type: "text",
              text: agentText("alreadyAnswered", { answer: answerText(form, item.result as never, ids) }),
            },
          ],
          details: { asked: false, formId: asked.formId, decisionIds: ids },
        };
      }
      // Its answer reaches the model as a message; the call never waits for it.
      if (asked.status === "open") deliver(form, asked.formId, asked.done);
      return {
        content: [{ type: "text", text: askedText(asked.formId, asked.status === "duplicate") }],
        details: { asked: true, formId: asked.formId, toolCallId },
      };
    },
    // The panel and the answer card are this package's display; Pi draws no frame around the tool.
    renderCall: () => empty,
    renderResult: () => empty,
  });

  addTool({
    name: "decision_close",
    label: "Close a settled question",
    description:
      "Close a form after all unanswered questions were settled elsewhere. Use a form this session asked or a package made available for this session to close. No answer or decision record is written or changed.",
    parameters: Type.Object(
      {
        formId: Type.String({
          description: "The form ID from decision_ask or the package that opened it in this session.",
        }),
        reference: Type.String({ description: "The decision ID or record that settled all unanswered questions." }),
      },
      { additionalProperties: false },
    ),
    executionMode: "sequential",
    renderShell: "self",
    async execute(_toolCallId, params, signal, _onUpdate, context) {
      const notClosed = (text: string) => ({ content: [{ type: "text" as const, text }], details: { closed: false } });
      if (signal?.aborted || !alive) return notClosed(agentText("closeStopped"));
      if (context.mode !== "tui") return notClosed(agentText("closeTerminalOnly"));
      if (ownerFinishing.has(params.formId)) return notClosed(agentText("closeNoWaitingForm"));
      let settled: ReturnType<Desk["closeSettled"]>;
      try {
        settled = desk.closeSettled(params.formId, params.reference, isAside);
      } catch {
        return notClosed(agentText("closeNotKept"));
      }
      if (!settled) return notClosed(agentText("closeNoWaitingForm"));
      const { formId, reference, requestId } = settled;
      let text = closedByAgent(plain(reference).text, Boolean(requestId));
      startAside.delete(formId);
      states.delete(formId);
      try {
        if (openPanel?.formId === formId) openPanel.end({ kind: "closed", answers: [] });
        else if (!settleAside(formId, { kind: "closed", answers: [] })) redrawOpenPanel?.();
      } catch {
        text += ` ${agentText("closeWidgetNotUpdated")}`;
      }
      if (requestId) {
        try {
          sendSettled(pi.events, requestId, formId, reference);
        } catch {
          // The receipt is already in the session. The package can recover it with the original request ID.
        }
      }
      return { content: [{ type: "text", text }], details: { closed: true, formId } };
    },
    renderCall: () => empty,
    renderResult: () => empty,
  });

  addTool({
    name: "decision_interpret",
    label: "Add your reading of a decision",
    description:
      "Add your interpretation to a decision filed in this session. It is saved in its own section marked as written by an agent; the person's answer is never changed.",
    promptGuidelines: [
      "State what the person's answer changes in the work, in short plain sentences. Omit boilerplate disclaimers listing things the person did not approve.",
    ],
    parameters: InterpretParams,
    async execute(_toolCallId, params, signal, _onUpdate, context) {
      ctx = context;
      if (signal?.aborted)
        return {
          content: [{ type: "text", text: agentText("interpretStopped") }],
          details: { ok: false },
        };
      const decision = desk.byDecision.get(params.decisionId);
      if (!decision)
        return {
          content: [{ type: "text", text: agentText("interpretNoDecision", { id: params.decisionId }) }],
          details: { ok: false },
        };
      const markdown = addInterpretation(decision.record.markdown, {
        text: params.text,
        by: writtenBy(context),
        at: new Date().toISOString(),
      });
      // The save goes on after a stop; the tool returns at once, and /decisions shows whether the record was filed.
      const abort = whenStopped(signal);
      const saving = desk.interpret(params.decisionId, markdown);
      const filing = await Promise.race([saving, abort.stopped]);
      abort.off();
      if (filing === "stopped") {
        saving.catch(() => {});
        return {
          content: [
            {
              type: "text",
              text: agentText("interpretStillSaving", { id: params.decisionId }),
            },
          ],
          details: { ok: false, stopped: true },
        };
      }
      return {
        content: [
          {
            type: "text",
            text: filing?.ok
              ? agentText("interpretAdded", { id: params.decisionId })
              : agentText("interpretNotSaved", { error: String(filing?.error) }),
          },
        ],
        details: { ok: Boolean(filing?.ok) },
      };
    },
  });

  pi.registerCommand(registeredName("/decisions"), {
    description: describe("/decisions"),
    handler: async (args, context) => {
      if (String(args ?? "").trim() === command("/decisions retry").argument) {
        const results = await desk.retryFailed();
        if (!alive) return;
        context.ui.setStatus("pi-decisions", undefined);
        const summary =
          results.length === 0
            ? NOTHING_TO_RETRY
            : results
                .map(({ decision, filing }) =>
                  filing.ok ? retriedFiled(decision.id, filing.location) : stillNotFiled(decision.id, filing.error),
                )
                .join("\n");
        if (results.every(({ filing }) => filing.ok)) tellInfo(context, summary);
        else context.ui.notify(summary, "error");
        return;
      }
      // The records version 1.0.0's /decisions remove moved aside stay out of the list.
      const removed = new Set<string>();
      for (const entry of context.sessionManager?.getEntries?.() ?? []) {
        if (entry.type !== "custom" || entry.customType !== REMOVED_ENTRY) continue;
        const id = (entry.data as { id?: string } | undefined)?.id;
        if (id) removed.add(id);
      }
      const lines = [...desk.byDecision.values()]
        .filter((d) => !removed.has(d.id))
        .map((d) => listLine(d.id, listedWhere(desk.saveState(d))));
      for (const settled of desk.settled.values()) {
        const closure = closedHow(settled, plain(settled.reference).text);
        lines.push(`${settled.questions.map((q) => plain(q).text).join(" | ")}: ${closure}`);
      }
      const waiting = desk.waitingQuestions(isAside) as Candidate[];
      for (const [k, c] of waiting.entries())
        lines.push(
          msg("pi", "waiting", {
            n: k + 1,
            questions: c.unanswered.map((i) => c.form.questions[i].text).join(" | "),
          }),
        );
      if (waiting.length) {
        // The hint about /answer comes from the decision /answer itself makes, so it is true in every state.
        const target = desk.answerTarget(isAside);
        const hint =
          openPanel?.form.questions.length === 1
            ? "answerOnScreenHint"
            : !openPanel && target.kind === "one" && target.last.form.id === waiting[0].form.id
              ? "answerHint"
              : "questionHint";
        lines.push(HINTS[hint]);
      }
      tellInfo(context, lines.length ? lines.join("\n") : msg("pi", "noneYet"));
    },
  });

  /** The package gets the same answer on submit and on rejoin, never a new filing on rejoin. */
  function busAnswer(item: ReturnType<Desk["submit"]>) {
    const a = item.result.answers[0];
    const kind = item.result.kind === "submitted" ? (a?.kind === "typed" ? "typed" : "option") : item.result.kind;
    const answer =
      item.result.kind === "submitted" && a ? (Array.isArray(a.answer) ? a.answer.join(", ") : a.answer) : null;
    return { kind, answer, note: a?.note ?? "" };
  }

  /**
   * Sends another package's answer on the event bus under its request id, then the filing. After a reload or restart
   * the asking package's new instance, subscribed again at its start, matches the answer by that id.
   */
  function answerOnBus(
    requestId: string,
    formId: string,
    done: Extract<ReturnType<typeof desk.ask>, { done: unknown }>["done"],
  ) {
    done
      .then(async (item) => {
        ownerFinishing.delete(formId);
        if (!alive || desk.settled.has(formId)) return;
        sendAnswer(pi.events, requestId, formId, busAnswer(item));
        const [filing] = await item.filed;
        if (filing && alive) sendFiled(pi.events, requestId, formId, filing);
      })
      .catch(() => {});
  }

  /** Tells displays which questions are open now (lib/displays.mjs). */
  function sendOpenForms() {
    if (!alive) return;
    sendForms(
      pi.events,
      ctx?.sessionManager.getSessionId() ?? null,
      [...desk.open.values()].map((open) => open.form),
    );
  }

  /** Ends an open question with the answer the person gave on a display, wherever the question stands. */
  function answerFromDisplay(formId: string, given: FormResult) {
    // A note typed in the panel goes with the answer, as it does with /answer.
    const items = states.get(formId)?.items ?? [];
    const result = { ...given, answers: given.answers.map((a, i) => ({ ...a, note: items[i]?.note.trim() ?? "" })) };
    const open = desk.open.get(formId)?.form;
    if (openPanel?.formId === formId) openPanel.end(result);
    else if (!settleAside(formId, result)) {
      if (!desk.answerWaiting(formId, result as never)) return false;
      if (open?.settleBySession) ownerFinishing.add(formId);
      // The open panel counts the questions that wait.
      redrawOpenPanel?.();
    }
    // The panel's place ends with it: the form's other questions, brought back later, start on a panel of their own.
    startAside.delete(formId);
    states.delete(formId);
    return true;
  }

  listenToDisplays(pi.events, {
    alive: () => alive,
    send: sendOpenForms,
    form: (formId) => desk.open.get(formId)?.form,
    answer: answerFromDisplay,
  });

  // Other packages ask one question at a time through the event bus.
  listen(pi.events, VERSION, (request) => {
    if (ctx?.mode !== "tui") return { ok: false, reason: "no terminal to show the question in" };
    const requestId = String(request.requestId);
    const checked = checkForm({ ...request, callId: `bus:${requestId}` }, formLimits());
    if (!checked.ok) return { ok: false, reason: checked.reason };
    const form = checked.form;
    if (request.settleBySession === true) form.settleBySession = true;
    let asked: ReturnType<Desk["ask"]>;
    try {
      // Keep the request before opening a panel, so a rejected request cannot leave a panel behind.
      asked = desk.ask(form, (kept) => pi.appendEntry(OPEN_ENTRY, { form: kept, requestId }));
    } catch {
      return { ok: false, reason: agentText("packageFormNotKept") };
    }
    // `pi-decisions close` keeps no request id, and the form id is made from this one, so its closure is this request's.
    if (asked.status === "closed" && (asked.settlement.requestId === requestId || asked.settlement.by === BY_COMMAND))
      return { ok: true, questionId: asked.formId, settledIn: asked.settlement.reference };
    if (asked.status === "answered-before" && asked.answered.form?.settleBySession === true)
      return { ok: true, questionId: asked.formId, previousAnswer: busAnswer(asked.answered) };
    if (asked.status !== "open") return { ok: false, reason: "duplicate", questionId: asked.formId };
    answerOnBus(requestId, asked.formId, asked.done);
    return { ok: true, questionId: asked.formId };
  });
}

function card(
  handleMouse: (event: { type: string; button: string }) => { handled: true } | undefined,
  lines: (width: number) => string[],
) {
  return { render: (width: number) => lines(width), invalidate: () => {}, handleMouse };
}
