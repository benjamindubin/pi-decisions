// Questions from other packages, over Pi's event bus. A package asks without importing this one, and works without it:
// when nothing answers its presence check, it keeps its own behavior.
//
//   decision-capabilities-request  ->  decision-capabilities         { schema, version, accepts, settleBySession }
//   decision-request               ->  decision-request-accepted     { schema, requestId, questionId }
//                                  or  decision-request-refused      { schema, requestId, reason, questionId? }
//   when the owner submits         ->  decision-answer               { schema, requestId, questionId, kind, answer, note }
//   when the session settles      ->  decision-settled              { schema, requestId, questionId, reference }
//   when the record is saved       ->  decision-filed                { schema, requestId, questionId, ok, ... }
//
// Pi runs event handlers synchronously, so the capabilities reply and the accepted or refused reply arrive before
// the sender's emit returns.

export const EVENTS = Object.freeze({
  capabilitiesRequest: "decision-capabilities-request",
  capabilities: "decision-capabilities",
  request: "decision-request",
  accepted: "decision-request-accepted",
  refused: "decision-request-refused",
  answer: "decision-answer",
  filed: "decision-filed",
  settled: "decision-settled",
});
export const REQUEST_SCHEMA = "decision-request.v1";
export const SETTLED_SCHEMA = "decision-settled.v1";

/**
 * Listens for presence checks and questions. `ask` shows a question and returns its id, or a refusal.
 * @param {{ on: (channel: string, handler: (data: unknown) => void) => () => void, emit: (channel: string, data: unknown) => void }} bus
 * @param {string} version
 * @param {(request: Record<string, unknown>) => { ok: true, questionId: string, settledIn?: string,
 *   previousAnswer?: { kind: string, answer: string | null, note: string } }
 *   | { ok: false, reason: string, questionId?: string }} ask
 */
export function listen(bus, version, ask) {
  const offCapabilities = bus.on(EVENTS.capabilitiesRequest, () => {
    bus.emit(EVENTS.capabilities, {
      schema: "decision-capabilities.v1",
      version,
      accepts: [REQUEST_SCHEMA],
      settleBySession: true,
    });
  });
  const offRequest = bus.on(EVENTS.request, (data) => {
    const request = /** @type {Record<string, unknown>} */ (data && typeof data === "object" ? data : {});
    // A request is known by its requestId exactly as sent; one that is blank, or not a string, gets no reply.
    const requestId = typeof request.requestId === "string" && request.requestId.trim() ? request.requestId : null;
    if (!requestId) return;
    const refuse = (/** @type {string} */ reason, /** @type {string} */ questionId = "") =>
      bus.emit(EVENTS.refused, {
        schema: "decision-request-refused.v1",
        requestId,
        reason,
        ...(questionId ? { questionId } : {}),
      });
    if (request.schema !== REQUEST_SCHEMA) {
      refuse(`unsupported schema ${String(request.schema)}`);
      return;
    }
    const outcome = ask(request);
    if (!outcome.ok) refuse(outcome.reason, outcome.questionId);
    else if (outcome.settledIn) sendSettled(bus, requestId, outcome.questionId, outcome.settledIn);
    else if (outcome.previousAnswer) sendAnswer(bus, requestId, outcome.questionId, outcome.previousAnswer);
    else
      bus.emit(EVENTS.accepted, { schema: "decision-request-accepted.v1", requestId, questionId: outcome.questionId });
  });
  return () => {
    offCapabilities();
    offRequest();
  };
}

/**
 * Tells the asking package what the owner answered.
 * @param {any} bus
 * @param {any} requestId
 * @param {any} questionId
 * @param {any} result
 */
export function sendAnswer(bus, requestId, questionId, result) {
  bus.emit(EVENTS.answer, {
    schema: "decision-answer.v1",
    requestId,
    questionId,
    kind: result.kind,
    answer: result.kind === "option" || result.kind === "typed" ? result.answer : null,
    note: result.note ?? "",
  });
}

/**
 * Tells the asking package a form was settled without a person's answer.
 * @param {{ emit: (channel: string, data: unknown) => void }} bus
 * @param {string} requestId
 * @param {string} questionId
 * @param {string} reference
 */
export function sendSettled(bus, requestId, questionId, reference) {
  bus.emit(EVENTS.settled, { schema: SETTLED_SCHEMA, requestId, questionId, reference });
}

/**
 * Tells the asking package whether the record was saved.
 * @param {any} bus
 * @param {any} requestId
 * @param {any} questionId
 * @param {any} filing
 */
export function sendFiled(bus, requestId, questionId, filing) {
  bus.emit(EVENTS.filed, {
    schema: "decision-filed.v1",
    requestId,
    questionId,
    ok: filing.ok,
    ...(filing.ok
      ? { location: filing.location, bytes: filing.bytes, sha256: filing.sha256 }
      : { error: filing.error }),
  });
}
