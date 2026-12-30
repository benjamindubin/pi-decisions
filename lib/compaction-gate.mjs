// While Pi compacts the session, whatever started the compaction, the package sends the model nothing; what it would
// send waits, in its own order, and goes once the compaction has ended and Pi takes messages again.
//
// Pi's events mark the compaction: session_before_compact starts it; session_compact or session_compact_failed ends it.
// Pi emits session_compact before it clears its compaction state, and only then submits a message the person typed
// during the compaction (compaction_end). So after an end the gate waits: until Pi reports itself idle, or a run or a
// turn starts. A message the person typed during or just after the compaction goes first: the gate stays shut until
// that message has entered the conversation, or Pi was idle at two checks in a row, which means it never started a run.
// Pi busy with no run the package saw start (a compaction that began before this instance, as after a reload) shuts the
// gate the same way. While shut, the gate asks Pi every `everyMs` whether it is idle, so it never waits for an event
// that does not come, and stops asking `limitMs` after it shut: Pi busy that long is not a compaction ending. The held
// messages are never dropped. They stay held and go at the next turn end, a turn start or the next session start, and
// `onLimit` lets the person know. Past the ceiling a message typed during the compaction no longer holds them at a turn
// end. An isIdle that throws means this instance is stale, and its watcher stops for good.

/** How long the gate keeps asking Pi whether it is idle, by default: ten minutes. */
const IDLE_LIMIT_MS = 10 * 60_000;

/** @param {any} content */
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((/** @type {any} */ b) => (b?.type === "text" ? String(b.text) : "")).join("")
      : "";

export class CompactionGate {
  /**
   * @param {{ isIdle: () => boolean, release: () => void, onLimit?: () => void, everyMs?: number, limitMs?: number }} o
   *   isIdle: whether Pi is idle; release: sends what waited, called once each time the gate opens; onLimit: called
   *   once when the gate stops asking at the ceiling, with messages still held.
   */
  constructor({ isIdle, release, onLimit, everyMs = 250, limitMs = IDLE_LIMIT_MS }) {
    this.isIdle = isIdle;
    this.release = release;
    this.onLimit = onLimit ?? (() => {});
    this.everyMs = everyMs;
    this.limitMs = limitMs;
    /** When the gate shut, for the ceiling; null while open. @type {number | null} */
    this.since = null;
    /** Whether the watcher stopped at the ceiling while the gate stayed shut. */
    this.expired = false;
    /** @type {"open" | "compacting" | "waiting" | "stopped"} */
    this.phase = "open";
    /** The person's message typed during the compaction, until it enters the conversation. @type {string | null} */
    this.typed = null;
    this.idleBefore = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.timer = null;
  }

  /** Whether a message now must wait. */
  get shut() {
    return this.phase === "compacting" || this.phase === "waiting" || this.typed !== null;
  }

  /** session_before_compact, for every reason. */
  started() {
    if (this.phase === "stopped") return;
    this.phase = "compacting";
    this.watch();
  }

  /**
   * session_compact or session_compact_failed, also for a compaction seen only as Pi busy. Pi asks the person's message
   * typed during it only after these handlers return, so the first check is on the next tick, after that input event.
   */
  ended() {
    if (this.phase !== "compacting" && this.phase !== "waiting") return;
    this.phase = "waiting";
    this.watch(0);
  }

  /** Pi busy with no run seen to start: a compaction this instance did not see begin. */
  busy() {
    if (this.phase !== "open" || this.typed !== null) return;
    this.phase = "waiting";
    this.watch();
  }

  /** The person's input event while the gate is shut: their message goes first. @param {string} text */
  input(text) {
    if (!this.shut || this.phase === "stopped") return;
    this.typed = text;
    this.idleBefore = false;
    this.watch();
  }

  /** message_start: the person's typed message entered the conversation. @param {any} message */
  entered(message) {
    if (this.typed === null || message?.role !== "user" || textOf(message.content) !== this.typed) return;
    this.typed = null;
    if (this.phase !== "compacting") this.open();
  }

  /** agent_start or turn_start: Pi takes messages again, queued in the run. */
  runStarted() {
    if (this.expired && this.phase === "waiting") this.typed = null;
    if (this.phase === "waiting" && this.typed === null) this.open();
  }

  /** agent_settled, or a timer tick: asks Pi whether it is idle. */
  check() {
    if (this.phase === "stopped" || !this.shut) return;
    let idle = false;
    try {
      idle = Boolean(this.isIdle());
    } catch {
      // A stale instance: Pi has shut it down, so nothing here can go out any more.
      this.stop();
      return;
    }
    // Past the ceiling, a turn end carries the held messages: the typed message no longer holds them.
    if (this.expired && idle && this.phase !== "compacting") this.typed = null;
    if (this.typed !== null) {
      if (idle && this.idleBefore) {
        this.typed = null;
        if (this.phase !== "compacting") this.open();
      }
      this.idleBefore = idle;
      return;
    }
    // A compaction that ended with no event this instance saw: Pi is never idle while it compacts.
    if (idle) this.open();
  }

  /** Session shutdown: nothing goes out afterwards. */
  stop() {
    this.phase = "stopped";
    this.typed = null;
    this.cancel();
  }

  /** @private */
  open() {
    this.phase = "open";
    this.since = null;
    this.expired = false;
    this.cancel();
    this.release();
  }

  /**
   * @private Asks Pi again every `everyMs` while the gate is shut, the first time after `first`, until `limitMs` after
   * the gate shut; then tells `onLimit` once and leaves the held messages for the next turn end or session start.
   */
  watch(first = this.everyMs) {
    this.cancel();
    this.since ??= Date.now();
    const tick = () => {
      this.timer = null;
      if (!this.shut) return;
      this.check();
      if (!this.shut || this.phase === "stopped") return;
      if (Date.now() - (this.since ?? Date.now()) < this.limitMs) {
        this.schedule(tick, this.everyMs);
        return;
      }
      if (this.expired) return;
      this.expired = true;
      this.onLimit();
    };
    this.schedule(tick, first);
  }

  /**
   * @private The checks never keep the process alive on their own: Pi runs while a session is open, and a session that
   * ends stops the gate. @param {() => void} tick @param {number} ms
   */
  schedule(tick, ms) {
    this.timer = setTimeout(tick, ms);
    this.timer.unref?.();
  }

  /** @private */
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
