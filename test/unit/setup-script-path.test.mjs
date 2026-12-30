// A script command given to setup as a relative path means the folder setup was run from, as a relative records folder
// does. Only the program counts: a name without a slash is found through PATH, and the arguments stay as given.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../helpers/setup-run.mjs";

test("a relative script path means the folder setup was run from, and nothing else changes", async (t) => {
  const s = sandbox(t);
  const from = join(s.home, "tools of mine");
  const cases = [
    ["./save.sh", join(from, "save.sh")],
    ["tools/save.sh", join(from, "tools", "save.sh")],
    ["../save.sh", join(s.home, "save.sh")],
    ["python3", "python3"],
    ["/opt/save.sh", "/opt/save.sh"],
    ["~/save.sh", "~/save.sh"],
  ];
  for (const [given, program] of cases)
    for (const command of [`${given} ./to out/in`, [given, "./to", "out/in"]]) {
      const run = await s.setup(["--answers", s.answers({ choice: "3", command })], {
        env: { PI_DECISIONS_SETUP_FROM: from },
      });
      assert.equal(run.code, 0, run.out);
      assert.deepEqual(
        JSON.parse(readFileSync(s.config, "utf8")).backend.command,
        [program, "./to", "out/in"],
        JSON.stringify(command),
      );
    }
});
