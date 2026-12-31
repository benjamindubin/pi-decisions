// Runs a program without blocking this process, so a stand-in model in this process can answer it.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Whether `id` may be signalled as a process or process group: a whole number above 1 that is not `own`, the test
 * process's own group. killSwitch and untilExited both decide with this.
 * @param {unknown} id
 * @param {number} own
 * @returns {id is number}
 */
export function believable(id, own) {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 1 && id !== own;
}

/**
 * The kill timer's view of a run: the process groups it may kill, the step and the last screen. The command's group
 * comes from spawn; the program's comes from the screen helper's {"pid": N} report. A report counts only when its whole
 * line has arrived. A group is signalled only when its id is believable: a whole number above 1 that is not this
 * process's own group. Anything else is refused and named in the failure. A report that completes after the timer has
 * fired is signalled then.
 * @param {{ kill: (group: number) => void, ownGroup: number }} options
 */
export function killSwitch({ kill, ownGroup }) {
  /** @type {number[]} */
  const groups = [];
  /** @type {string[]} */
  const refused = [];
  let programReported = false;
  /** Whether the command reports as the screen helper does: a whole report has arrived. */
  let helper = false;
  /** @type {unknown} */
  let step;
  /** @type {string[]} */
  let screen = [];
  let pending = "";
  let fired = false;
  const signal = (/** @type {number} */ group) => {
    try {
      kill(group);
    } catch {
      // the group has no process left
    }
  };
  const add = (/** @type {unknown} */ group) => {
    if (group === undefined || groups.includes(/** @type {number} */ (group))) return;
    if (!believable(group, ownGroup)) {
      refused.push(`refused to signal process group ${String(group)}: not a believable id`);
      return;
    }
    groups.push(group);
    if (fired) signal(group);
  };
  return {
    /** @param {number | undefined} pid */
    command(pid) {
      add(pid);
    },
    /** @param {string} chunk */
    stdout(chunk) {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        /** @type {any} */
        let report;
        try {
          report = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof report !== "object" || report === null) continue;
        helper = true;
        if ("pid" in report) {
          programReported = true;
          add(report.pid);
        }
        if ("step" in report) step = report.step;
        if (Array.isArray(report.screen)) screen = report.screen;
      }
    },
    /** Kills every group it knows, and returns the failure message: the step, any refusal, and the last screen. */
    fire() {
      fired = true;
      for (const group of groups) signal(group);
      const notes = [...refused];
      if (helper && !programReported) notes.push("the program's process id was never reported");
      const last = screen.filter((line) => typeof line === "string" && line.trim()).join("\n");
      return [`stopped by the kill timer on step ${JSON.stringify(step)}`, ...notes, "Last screen:", last].join("\n");
    },
    /** The groups it knows, each believable. */
    groups() {
      return [...groups];
    },
    /** Kills what is left in every group it knows, after the command has exited. */
    sweep() {
      for (const group of groups) signal(group);
    },
  };
}

/** The kill timer each terminal run gets, and the bound on a test's wait for the processes it started to exit. */
export const KILL_TIMER_MS = 150_000;

/**
 * This process's own process group, which a kill must never reach. It is looked up when a run starts, not when this
 * file loads, so loading the helper needs no ps.
 */
function ownGroup() {
  let output;
  try {
    output = psOutput(["-o", "pgid=", "-p", String(process.pid)]);
  } catch (error) {
    throw new Error(`run-async.mjs: ${/** @type {Error} */ (error).message}`);
  }
  const group = Number(output.trim());
  if (!Number.isSafeInteger(group) || group <= 0)
    throw new Error("run-async.mjs: ps did not give this process's group");
  return group;
}

/**
 * The output of ps with `args`. It throws, naming the failure, when ps cannot be run, ends by a signal, exits with an
 * error, or gives no output stream at all. Output that is empty or unreadable is returned as it is: each caller refuses
 * it, ownGroup when it holds no group and running when its list leaves out this process.
 * @param {string[]} args
 */
function psOutput(args) {
  // The list holds every command in full, which on a busy computer is more than Node's default of 1 MiB.
  const ps = spawnSync("ps", args, { encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY });
  if (ps.error) throw new Error(`ps could not be run: ${ps.error.message}`);
  if (ps.signal) throw new Error(`ps was ended by ${ps.signal}`);
  if (ps.status !== 0) throw new Error(`ps exited with status ${ps.status}: ${(ps.stderr ?? "").trim()}`);
  if (typeof ps.stdout !== "string") throw new Error("ps gave no output to read");
  return ps.stdout;
}

/**
 * The processes still running, with their process groups and commands. An exited process not yet collected counts as
 * gone. A process counts as gone only when ps ran and its list left it out: when ps cannot be run, ends by a signal or
 * with an error, or prints a list without this process in it, this throws naming that, and never answers "gone".
 */
function running() {
  const list = psOutput(["-A", "-o", "pid=,pgid=,stat=,command="])
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((m) => m !== null && !m[3]?.startsWith("Z"))
    .map((m) => ({ pid: Number(m?.[1]), pgid: Number(m?.[2]), command: m?.[4] ?? "" }));
  // A list that leaves out this very process is not a list of what is running.
  if (!list.some((p) => p.pid === process.pid))
    throw new Error("ps did not list this process, so its list cannot be read");
  return list;
}

/**
 * Waits until every process a test started has exited: each of `pids`, and each process in one of `groups`. A process
 * sent SIGKILL can show as running for an instant before the kernel ends it. The wait is bounded by KILL_TIMER_MS
 * (a test of this function passes a shorter `limit`): when that passes, it ends the processes still running by their
 * ids and throws, naming each by id and command. It throws before it waits when an id or a group is not believable,
 * the same rule killSwitch applies, or is this process.
 * @param {{ pids: number[], groups: number[] }} started
 * @param {number} [limit]
 */
export async function untilExited({ pids, groups }, limit = KILL_TIMER_MS) {
  const own = ownGroup();
  for (const id of [...pids, ...groups]) {
    if (!believable(id, own) || id === process.pid) throw new Error(`untilExited: ${id} is not a believable id`);
  }
  const deadline = Date.now() + limit;
  for (;;) {
    // One reading decides both whether to wait on and what the failure names.
    const still = running().filter((p) => pids.includes(p.pid) || groups.includes(p.pgid));
    if (still.length === 0) return;
    if (Date.now() > deadline) {
      for (const p of still) {
        try {
          if (p.pid !== process.pid) process.kill(p.pid, "SIGKILL");
        } catch {
          // it has exited
        }
      }
      throw new Error(
        `still running ${limit} ms after the kill, now ended by id:\n${still.map((p) => `${p.pid} ${p.command}`).join("\n")}`,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * Runs `command` in a process group of its own and resolves with its output and process id once it has exited.
 *
 * The command is expected to be the screen helper, test/helpers/pty-screen.py, run directly or through uv. It reports
 * on standard output, one JSON object per line, the process id of the program in its pseudo-terminal, which leads a
 * process group of its own, each step as it starts, and each new screen. killSwitch decides which reports count and
 * which ids may be signalled.
 *
 * The first of two events decides between success and a timeout, and the other cannot change that. When
 * `options.timeout` milliseconds pass before the command has closed, the outcome is a failure built from those reports,
 * the step it was on and the last screen, and SIGKILL goes at once to the command's process group and the program's:
 * there is no graceful exit and no wait for the pipes to close before it. When the command closes first, the outcome is
 * its output, and anything left in either group gets SIGKILL. Either way the run then waits, after SIGKILL and before
 * it settles, until every group it killed is gone, reading the groups again after each wait so a group reported
 * meanwhile is waited for too; then it settles once with the outcome. The one thing that still changes the result is a
 * failure of that wait itself: it makes any outcome a failure, and is added to a timeout's message. That wait is
 * `options.awaitExit`, untilExited unless a test holds it, and so bounded by KILL_TIMER_MS. `options.onClose` lets a
 * test see the close.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, timeout: number,
 *   awaitExit?: (ids: { pids: number[], groups: number[] }) => Promise<void>, onClose?: () => void }} options
 * @returns {Promise<{ stdout: string, stderr: string, pid: number | undefined }>}
 */
export function runAsync(command, args, options) {
  const own = ownGroup();
  const awaitExit = options.awaitExit ?? untilExited;
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const ks = killSwitch({ kill: (group) => process.kill(-group, "SIGKILL"), ownGroup: own });
    ks.command(child.pid);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      ks.stdout(chunk);
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    // The outcome, set by the first of the kill timer and the child's close; the other cannot change it. Only a
    // failure of the exit wait itself still can: it makes any outcome a failure, added to a timeout's message.
    /** @type {{ ok: true, value: { stdout: string, stderr: string, pid: number | undefined } } | { ok: false, error: Error } | undefined} */
    let outcome;
    /** The one completion path: after the kill, wait for the groups to be gone, then settle with the outcome. */
    const complete = async () => {
      let waited = 0;
      try {
        // A group reported during a wait is killed by the kill switch; read the groups again after each wait, and
        // wait again until a reading adds none.
        for (let groups = ks.groups(); groups.length > waited; groups = ks.groups()) {
          waited = groups.length;
          await awaitExit({ pids: [], groups });
        }
      } catch (error) {
        const failure = /** @type {Error} */ (error).message;
        outcome = {
          ok: false,
          error: new Error(outcome?.ok === false ? `${outcome.error.message}\n${failure}` : failure),
        };
      }
      if (outcome?.ok) resolvePromise(outcome.value);
      else if (outcome) rejectPromise(outcome.error);
    };
    /** @param {NonNullable<typeof outcome>} first */
    const settle = (first) => {
      if (outcome) return;
      outcome = first;
      complete();
    };
    const timer = setTimeout(() => {
      settle({ ok: false, error: new Error(`${ks.fire()}\n${stderr}`) });
    }, options.timeout);
    child.on("close", () => {
      clearTimeout(timer);
      ks.sweep();
      options.onClose?.();
      settle({ ok: true, value: { stdout, stderr, pid: child.pid } });
    });
  });
}

/**
 * The ids a stand-in wrote to `file`, read only from complete lines: text after the last newline is an unfinished
 * record and is left out, so a file cut in the middle of a number gives nothing for that number. A missing file gives
 * none. Each line holds ids separated by spaces; a stand-in writes its line in one write.
 * @param {string} file
 * @returns {number[]}
 */
export function readIds(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const end = text.lastIndexOf("\n");
  if (end < 0) return [];
  return text
    .slice(0, end)
    .split(/\s+/)
    .filter((word) => word !== "")
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

/**
 * A test's cleanup for processes it started without handing them to untilExit: sends SIGKILL to each believable id in
 * `pids` and to each believable group in `groups`, then waits for them to be gone with untilExited, bounded by
 * KILL_TIMER_MS. An id that is not believable, 0, 1, not a whole number, the test's own group or its own pid, is
 * skipped without a signal. `kill` is process.kill unless a test passes a stand-in.
 * @param {{ pids: number[], groups: number[] }} started
 * @param {{ kill?: (id: number, signal: NodeJS.Signals) => void }} [options]
 */
export async function killAndAwait({ pids, groups }, { kill = (id, signal) => process.kill(id, signal) } = {}) {
  const own = ownGroup();
  const keep = (/** @type {number} */ id) => believable(id, own) && id !== process.pid;
  const ids = { pids: pids.filter(keep), groups: groups.filter(keep) };
  for (const id of ids.pids) {
    try {
      kill(id, "SIGKILL");
    } catch {
      // it has exited
    }
  }
  for (const group of ids.groups) {
    try {
      kill(-group, "SIGKILL");
    } catch {
      // the group has no process left
    }
  }
  await untilExited(ids);
}
