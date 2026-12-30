#!/usr/bin/env python3
"""Runs a command in a pseudo-terminal, follows a list of steps, and saves screen grids.

Usage: pty-screen.py COLS ROWS STEPS_JSON OUT_JSON -- COMMAND [ARG...]

STEPS_JSON is a list of steps, run in order:
  {"until": "text"}                  wait until the screen shows the text, with no time limit; fails when the
                                     program ends first
  {"until": "text", "timeout": 30}   the same, and fails after that many seconds
  {"wait": 1.5}                      keep reading for that many seconds
  {"send": "text"}                   type the text; JSON escapes give keys, such as "\\r" for Enter
  {"click": "text"}                  press and release on the only line containing the text
  {"snap": "name"}                   save the screen, one string per row, under that name

After a send or a click, it reads for up to 0.3 seconds, and stops sooner once the program has written something and
then nothing for 0.1 seconds: it has drawn what the key did. Before a snap, or as the last step, it reads the whole 0.3
seconds, so a screen saved right after a key is saved as late as ever. At the end it presses Ctrl+C twice, reading
the same way for up to 0.5 seconds after each.

OUT_JSON receives {"snapshots": {...}, "ok": true} or, when a step fails, "ok": false with the step and the last
screen. The screen is emulated with pyte, so a grid is the text a person would see, one cell per character.

While it runs, it prints one JSON object per line on standard output, so the test that started it can name the step
and the last screen when its kill timer ends the run: {"pid": N} for the command, which leads its own process group,
then {"step": {...}} as each step starts and {"screen": [...]} whenever the screen changes.
"""

import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

import pyte  # type: ignore[import-not-found]

# The longest the helper reads after a key or a click, giving the program time to act on it.
KEY_WAIT = 0.3
# The program has drawn what a key did once it has written something and then nothing for this long.
QUIET = 0.1


def main() -> int:
    if len(sys.argv) < 7 or sys.argv[5] != "--":
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    with open(sys.argv[3], encoding="utf-8") as f:
        steps = json.load(f)
    out_path, command = sys.argv[4], sys.argv[6:]
    screen = pyte.Screen(cols, rows)
    stream = pyte.ByteStream(screen)
    pid, fd = pty.fork()
    if pid == 0:
        # The command comes from the test that runs this helper, never from outside input.
        os.execvp(command[0], command)  # nosec B606 # noqa: S606 # nosemgrep: python.lang.security.audit.dangerous-os-exec-tainted-env-args.dangerous-os-exec-tainted-env-args

    def tell(what: dict[str, object]) -> None:
        sys.stdout.write(json.dumps(what, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    # pty.fork starts the command in a session of its own, so it leads its own process group.
    tell({"pid": pid})
    fcntl_size = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, fcntl_size)

    ended = False

    shown: list[str] = []

    def read(seconds: float, settle: bool = False) -> None:
        """Reads the program's output for up to `seconds`. With `settle`, it stops sooner, once the program has written
        something and then nothing for QUIET seconds."""
        nonlocal ended, shown
        end = time.monotonic() + seconds
        wrote = False
        last = 0.0
        while time.monotonic() < end:
            if settle and wrote and time.monotonic() - last >= QUIET:
                break
            ready, _, _ = select.select([fd], [], [], 0.05)
            if ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    data = b""
                if not data:
                    ended = True
                    break
                stream.feed(data)
                wrote = True
                last = time.monotonic()
        # Every way out of the loop reports the screen, the program's end included, so the last screen is never lost.
        if grid() != shown:
            shown = grid()
            tell({"screen": shown})

    def grid() -> list[str]:
        return [line.rstrip() for line in screen.display]

    result: dict[str, object] = {"snapshots": {}, "ok": True}
    snapshots: dict[str, list[str]] = {}

    def settles(index: int) -> bool:
        """Whether the read after the key at `index` may stop once the program has drawn: not before a snap, nor at the
        end."""
        return index + 1 < len(steps) and "snap" not in steps[index + 1]

    for index, step in enumerate(steps):
        tell({"step": step})
        if "until" in step:
            limit = step.get("timeout")
            end = None if limit is None else time.monotonic() + float(limit)
            while not any(step["until"] in line for line in grid()):
                if ended or (end is not None and time.monotonic() > end):
                    reason = "the program ended" if ended else "timed out"
                    result.update(ok=False, failed=step, reason=reason, screen=grid())
                    break
                read(0.2)
            if not result["ok"]:
                break
        elif "wait" in step:
            read(float(step["wait"]))
        elif "click" in step:
            text = step["click"]
            matches = [(y, line.index(text)) for y, line in enumerate(grid()) if text in line]
            if len(matches) != 1:
                result.update(ok=False, failed=step, reason="the click target was not unique", screen=grid())
                break
            y, x = matches[0]
            os.write(fd, f"\x1b[<0;{x + 1};{y + 1}M\x1b[<0;{x + 1};{y + 1}m".encode())
            read(KEY_WAIT, settles(index))
        elif "send" in step:
            os.write(fd, step["send"].encode())
            read(KEY_WAIT, settles(index))
        elif "snap" in step:
            snapshots[step["snap"]] = grid()
    result["snapshots"] = snapshots
    for _ in range(2):
        try:
            os.write(fd, b"\x03")
        except OSError:
            break
        read(0.5, settle=True)
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            break
        end = time.monotonic() + 2
        while time.monotonic() < end:
            if os.waitpid(pid, os.WNOHANG) != (0, 0):
                break
            time.sleep(0.1)
        else:
            continue
        break
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1, ensure_ascii=False)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
