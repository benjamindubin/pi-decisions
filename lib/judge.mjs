// The judge: the one rule Pi and Claude Code share for filing a message the person typed without being asked to. When a
// decision model is configured, each message the person types is put to it as one yes-or-no question
// (prompts/is-decision.json), with the assistant's last words before it. A probability of yes at or above the cut-off
// files the message, verbatim, through the configured backend. Anything else files nothing: a "no", a model that cannot
// be reached, an answer that is not a probability, or a stop. Nothing here asks the person or the agent anything, and
// nothing is retried.
//
// The decision model is a System One decision model: a Pi classifier model on a System One API, or an endpoint that
// serves the System One API (POST <url>/systemone), such as llama.cpp's for decision models. docs/reference.md,
// "The decision model", describes the request.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "./long-timer.mjs";
import { msg } from "./messages.mjs";

/** The id of the one question the judge asks. */
export const QUESTION_ID = "is-decision";
/** How much of the person's message the model sees: the first characters. */
export const MESSAGE_CHARS = 4000;
/** How much of the assistant's last message the model sees: the last characters. */
export const ASSISTANT_CHARS = 1500;

const QUESTION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "prompts", "is-decision.json"), "utf8"),
);

/**
 * Whether a message is put to the judge: it has words, and it is not a command (a slash at its start).
 * @param {unknown} text
 */
export function judgeable(text) {
  return typeof text === "string" && text.trim() !== "" && !text.trimStart().startsWith("/");
}

/**
 * The classifier context for one message: the state the model reads and its one question.
 * @param {string} message  what the person typed
 * @param {string | null | undefined} assistantBefore  the assistant's last text before it, if any
 */
export function judgeRequest(message, assistantBefore) {
  return {
    state: {
      message: message.slice(0, MESSAGE_CHARS),
      assistant_before: (assistantBefore ?? "").slice(-ASSISTANT_CHARS),
    },
    questions: { [QUESTION_ID]: { ...QUESTION, criteria: { ...QUESTION.criteria } } },
  };
}

/** The shortest fragment of a token that `withoutToken` removes, apart from a shorter whole token. */
export const TOKEN_PIECE = 6;

/**
 * Whether a token can go in a header value unchanged: printable ASCII, no space at either end, not empty. A line
 * break or another control character is refused here, before any request, because a request library's refusal of a
 * header can quote the whole value in its error message.
 * @param {unknown} token
 */
export function usableToken(token) {
  return typeof token === "string" && /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(token);
}

/**
 * Why the token read from `where` cannot be used. It names where the token is read from and says nothing of its value,
 * not even its length.
 * @param {string} where
 */
export const tokenProblem = (where) => msg("judge", "tokenUnusable", { where });

/**
 * `text` with the token removed: the whole token, and every piece of it TOKEN_PIECE or more characters long. Every
 * error from the request path passes through here before it goes anywhere, so a library message that quotes a header
 * cannot carry the token out. At each place in the text the longest piece of the token starting there is replaced.
 * A replacement containing a matching piece gives way to one made entirely of non-ASCII characters, and no piece
 * can form across either replacement.
 * @param {string} text
 * @param {string | null | undefined} token
 */
export function withoutToken(text, token) {
  if (!token) return text;
  let out = "";
  let i = 0;
  const shortest = Math.min(token.length, TOKEN_PIECE);
  let replacement = REMOVED;
  for (let at = 0; at + shortest <= REMOVED.length; at++)
    if (token.includes(REMOVED.slice(at, at + shortest))) {
      replacement = "\u2039…\u203a";
      break;
    }
  while (i < text.length) {
    let longest = 0;
    for (let n = Math.min(token.length, text.length - i); n >= shortest; n--)
      if (token.includes(text.slice(i, i + n))) {
        longest = n;
        break;
      }
    if (longest) {
      out += replacement;
      i += longest;
    } else out += text[i++];
  }
  return out;
}

/** What stands in a text where the token was, unless its words match the token. */
const REMOVED = msg("judge", "tokenRemoved");

/**
 * @typedef {{ stopReason: "stop" | "error" | "aborted", answers: Record<string, any>, errorMessage?: string }} ClassifierResult
 * @typedef {(context: ReturnType<typeof judgeRequest>, options?: { signal?: AbortSignal }) => Promise<ClassifierResult>} Classify
 */

/**
 * Asks a System One endpoint. Never throws: a failure is a result with stopReason "error" and the reason.
 * @param {{ url: string, model: string, token?: string | null, context: ReturnType<typeof judgeRequest>,
 *   signal?: AbortSignal, timeoutMs?: number, fetchImpl?: typeof fetch }} o
 * @returns {Promise<ClassifierResult>}
 */
export async function askEndpoint({
  url,
  model,
  token = null,
  context,
  signal,
  timeoutMs = 30_000,
  fetchImpl = fetch,
}) {
  // A token that cannot go in a header is refused before the request, and nothing of it is said.
  if (token != null && !usableToken(token))
    return { stopReason: "error", answers: {}, errorMessage: tokenProblem(msg("judge", "settingsName")) };
  const limit = timeLimit(timeoutMs, signal);
  const combined = limit.signal;
  try {
    // System One names a yes-or-no question "noul"; Pi's classifier interface names it "bool".
    const questions = Object.fromEntries(
      Object.entries(context.questions).map(([id, q]) => [id, q.type === "bool" ? { ...q, type: "noul" } : q]),
    );
    /** @type {Record<string, string>} */
    const headers = { "content-type": "application/json", authorization: "Bearer local" };
    if (token) headers["x-classifier-token"] = token;
    const res = await fetchImpl(new URL("systemone", `${String(url).replace(/\/+$/, "")}/`), {
      method: "POST",
      headers,
      body: JSON.stringify({ model, state: context.state, questions }),
      // A redirect would carry the token to another address, so it is never followed, and it is no answer.
      redirect: "manual",
      signal: combined,
    });
    if (res.status >= 300 && res.status < 400) throw new Error(msg("judge", "redirected", { status: res.status }));
    if (!res.ok) throw new Error(msg("judge", "http", { status: res.status }));
    /** @type {any} */
    const body = await res.json();
    /** @type {Record<string, any>} */
    const answers = {};
    for (const id of Object.keys(context.questions)) {
      const a = body?.answers?.[id];
      if (a?.type !== "noul") throw new Error(msg("judge", "noYesNo", { name: id }));
      answers[id] = { type: "bool", probability: a.noul };
    }
    return { stopReason: "stop", answers };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return {
      stopReason: signal?.aborted ? "aborted" : "error",
      answers: {},
      errorMessage: withoutToken(
        timedOut ? msg("judge", "slow", { ms: timeoutMs }) : error instanceof Error ? error.message : String(error),
        token,
      ),
    };
  } finally {
    limit.done();
  }
}

/**
 * A signal that fires when `signal` does, or after `ms` with a "TimeoutError" reason. Its timer keeps the process
 * alive until it fires or `done` is called, so a judgment always ends; AbortSignal.timeout's timer does not, and a
 * process with nothing else to do would exit before the limit.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function timeLimit(ms, signal) {
  const controller = new AbortController();
  const callOff = after(
    () => controller.abort(new DOMException(msg("judge", "noAnswerWithin", { ms }), "TimeoutError")),
    ms,
  );
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      callOff();
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * The classifier the settings name, ready to call, or why there is none. In Pi, `registry` is Pi's model registry; outside
 * Pi a Pi model cannot be called.
 * @param {{ classifier?: any, classifierTimeoutMs?: number }} config
 * @param {{ registry?: any, env?: Record<string, string | undefined>, secretsPath?: string }} where
 * `tokenFrom` names where the endpoint's token was read, or is null when there is none. The token itself is not
 * returned; one that cannot go in a header, or a secrets file that cannot be read, leaves no classifier and a
 * `problem` that names where it was read.
 * @returns {{ classify: Classify | null, label?: string, tokenFrom?: string | null, problem?: string }}
 */
export function classifierFor(config, { registry, env = process.env, secretsPath } = {}) {
  const c = config.classifier;
  if (!c) return { classify: null };
  const timeoutMs = config.classifierTimeoutMs ?? 30_000;
  if (typeof c.url === "string" && c.url) {
    const label = msg("judge", "label", { model: c.model, url: c.url });
    const found = env.PI_DECISIONS_CLASSIFIER_TOKEN
      ? { token: env.PI_DECISIONS_CLASSIFIER_TOKEN, from: "PI_DECISIONS_CLASSIFIER_TOKEN" }
      : savedToken(secretsPath);
    if (found?.problem) return { classify: null, label, tokenFrom: found.from, problem: found.problem };
    if (found && !usableToken(found.token))
      return { classify: null, label, tokenFrom: found.from, problem: tokenProblem(found.from) };
    const token = found ? /** @type {string} */ (found.token) : null;
    return {
      label,
      tokenFrom: found?.from ?? null,
      classify: (context, options) =>
        askEndpoint({ url: c.url, model: c.model, token, context, signal: options?.signal, timeoutMs }),
    };
  }
  const [provider, ...rest] = String(c.model ?? "").split("/");
  const id = rest.join("/");
  if (!registry) return { classify: null, label: c.model, problem: msg("judge", "piOnly", { model: c.model }) };
  let model;
  try {
    model = registry.getModelOfType?.("classifier", provider, id);
  } catch {
    model = undefined;
  }
  if (!model) return { classify: null, label: c.model, problem: msg("judge", "notInPi", { model: c.model }) };
  return {
    label: c.model,
    classify: async (context, options) => {
      const limit = timeLimit(timeoutMs, options?.signal);
      let result;
      try {
        result = await registry.classify(model, context, { signal: limit.signal });
      } finally {
        limit.done();
      }
      // The time limit ended it, not the caller: the model did not answer.
      if (!options?.signal?.aborted && result?.stopReason === "aborted")
        return {
          ...result,
          stopReason: "error",
          errorMessage: msg("judge", "slow", { ms: timeoutMs }),
        };
      return result;
    },
  };
}

/**
 * The endpoint token saved in the owner-only secrets file and where it was read, or null when the file or the key is
 * missing. A value that is there is returned whatever it holds, so the caller can refuse one that is not usable. A file
 * that is there but cannot be read is a `problem` in words of its own, since the error of a JSON parser quotes the file.
 * @param {string | undefined} path
 * @returns {{ token?: unknown, from: string, problem?: string } | null}
 */
function savedToken(path) {
  if (!path) return null;
  const from = msg("judge", "tokenIn", { path });
  let token;
  try {
    token = JSON.parse(readFileSync(path, "utf8"))?.classifierToken;
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === "ENOENT") return null;
    const why = code ? msg("judge", "tokenCannotBeRead", { code }) : msg("judge", "tokenNotJson");
    return { from, problem: msg("judge", "tokenUnread", { path, why }) };
  }
  return token === undefined || token === null ? null : { token, from };
}

/**
 * Judges one message. Never throws.
 * @param {{ message: string, assistantBefore?: string | null, classify: Classify, cutoff: number, signal?: AbortSignal }} o
 * @returns {Promise<{ outcome: "file" | "skip", probability: number } | { outcome: "unreachable", error: string }
 *   | { outcome: "aborted" }>}
 */
export async function judge({ message, assistantBefore, classify, cutoff, signal }) {
  let result;
  try {
    result = await classify(judgeRequest(message, assistantBefore), { signal });
  } catch (error) {
    if (signal?.aborted) return { outcome: "aborted" };
    return { outcome: "unreachable", error: error instanceof Error ? error.message : String(error) };
  }
  // Only the caller's stop is a stop. A classifier that ends "aborted" on its own, such as at its time limit, did not
  // answer.
  if (signal?.aborted) return { outcome: "aborted" };
  if (result?.stopReason === "aborted")
    return { outcome: "unreachable", error: result.errorMessage ?? msg("judge", "tooSlow") };
  if (result?.stopReason !== "stop")
    return { outcome: "unreachable", error: result?.errorMessage ?? msg("judge", "noResult") };
  const p = result.answers?.[QUESTION_ID]?.probability;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1)
    return { outcome: "unreachable", error: msg("judge", "badProbability") };
  return { outcome: p >= cutoff ? "file" : "skip", probability: p };
}
