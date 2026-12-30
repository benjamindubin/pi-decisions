// A test-only extension that acts as another package's helper process does: at the session's start it starts a child
// process in Pi's process group that makes a folder in its temporary folder and is still running when Pi quits. The
// test's sweep ends the child with SIGKILL, so the child never removes its folder.
import { spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The start of the name of the folder the child makes. */
export const LEFT_BY_A_CHILD = "left-by-a-child-";

export default function leavesTemp(pi: ExtensionAPI) {
  pi.on("session_start", () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        `require("node:fs").mkdirSync(require("node:path").join(require("node:os").tmpdir(), "${LEFT_BY_A_CHILD}" + process.pid)); setInterval(() => {}, 60000);`,
      ],
      { stdio: "ignore" },
    );
    child.on("error", () => {});
    child.unref();
  });
}
