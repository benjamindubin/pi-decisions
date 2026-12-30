// How the terminal tests run real Pi: a process under Pi leaves its temporary files in the test's own folder, and a Pi
// slow to start still gets the prompt.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { check, missing, repo, runPi } from "../helpers/terminal.mjs";

const leavesTemp = join(repo, "test", "helpers", "leaves-temp.ts");

// Pi with other packages runs their helper processes, and a test's sweep ends whatever is left of them with SIGKILL, so
// a helper stopped in the middle never removes its temporary files. Each run gives Pi a temporary folder inside the
// test's own folder, which goes when the test ends, so nothing a run's processes leave reaches the suite's folder.
test("a temporary folder a process under Pi leaves goes with the test's own folder, not the suite's", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  const before = new Set(readdirSync(tmpdir()));
  const run = await runPi({ withInstalled: false, captureName: "temp-folder-stock", extra: [leavesTemp] });
  check(run);
  const fromThisRun = (/** @type {string} */ folder) =>
    readdirSync(folder).filter((n) => n.startsWith("left-by-a-child-") && !before.has(n));
  assert.deepEqual(fromThisRun(tmpdir()), [], "nothing left in the suite's temporary folder");
  assert.equal(fromThisRun(join(dirname(run.cwd), "tmp")).length, 1, "the child's folder is in the run's own folder");
});

// A package that runs something slow while it loads holds Pi's start. Pi takes an Enter pressed before it is ready
// as "Startup is still in progress" and keeps the text in the prompt, so a test that types after a fixed wait loses
// its prompt. The steps wait until Pi has started.
test("a Pi slow to start still gets the prompt, because the steps wait until it has started", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  check(
    await runPi({
      withInstalled: false,
      captureName: "slow-start-stock",
      extra: [join(repo, "test", "helpers", "slow-start.ts")],
    }),
  );
});
