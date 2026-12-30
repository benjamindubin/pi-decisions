// The decision model judging a typed message, in real Pi with a stand-in decision-model endpoint: on stock Pi and with
// every installed package beside it, and across a real /reload.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standIn } from "../helpers/stand-in.mjs";
import { fakeModel, missing, runPi, STARTED } from "../helpers/terminal.mjs";

// The message is filed with the model's probability, the card says so, and nothing about it reaches the model.
for (const withInstalled of [false, true])
  test(`${withInstalled ? "with every installed Pi package beside it" : "on stock Pi alone"}, a typed decision the decision model judges yes is filed and the model is told nothing`, {
    skip: missing.length ? `needs ${missing.join(", ")}` : false,
  }, async (t) => {
    const server = await standIn((body) => (body.state.message === "go with plan B" ? 0.83 : 0.1));
    t.after(server.close);
    const run = await runPi({
      withInstalled,
      captureName: withInstalled ? "judged-installed" : "judged-stock",
      settings: { backend: { kind: "cwd" }, classifier: { url: server.url, model: "example-decider" } },
      script: ["Plan A or plan B?", "Going with plan B.", "Still here."],
      steps: [
        STARTED,
        { send: "Which plan?\r" },
        { until: "Plan A or plan B?", timeout: 30 },
        { send: "go with plan B\r" },
        { until: "Going with plan B.", timeout: 30 },
        { until: "Filed by the decision model (0.83)", timeout: 30 },
        { snap: "judged" },
        { send: "Are you there?\r" },
        { until: "Still here.", timeout: 30 },
      ],
    });
    assert.equal(
      run.screens.ok,
      true,
      JSON.stringify(run.screens.failed ?? run.screens.error ?? "") + (run.screens.screen ?? []).join("\n"),
    );
    const folder = join(run.cwd, "decisions");
    const records = readdirSync(folder).filter((f) => f.endsWith(".md"));
    assert.equal(records.length, 1, "one record: the judged message");
    const record = readFileSync(join(folder, records[0]), "utf8");
    assert.match(record, /^filed_by: "decision model"$/m);
    assert.match(record, /^judge_probability: 0\.83$/m);
    assert.match(record, /> Plan A or plan B\?/);
    assert.match(record, /> go with plan B\n/);
    assert.equal(server.got.length, 3, "each typed message went to the decision model");
    const sent = JSON.stringify(run.requests);
    assert.doesNotMatch(sent, /decision model|dec-[0-9a-f]{12}|Filed/i, "the model is told nothing of the filing");
  });

// A real /reload while the decision model is still judging a message. Pi evaluates the extension's TypeScript entry
// again and shares the .mjs modules it imports, so the next instance's entry code is new: the judgment, started by the
// old instance, is taken over and filed by the new one.
test("a judgment held across a real reload is taken over and filed once by the next instance", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async (t) => {
  // Held until the model has the prompt typed after the reload, so the verdict reaches the next instance.
  const afterReload = () =>
    fakeModel().requests.some((r) => JSON.stringify(r).includes("Still with me after the reload?"));
  const server = await standIn(async (body) => {
    if (body.state.message !== "drop the cache") return 0.1;
    while (!afterReload()) await new Promise((r) => setTimeout(r, 20));
    return 0.83;
  });
  t.after(server.close);
  const run = await runPi({
    withInstalled: false,
    captureName: "judged-across-reload-stock",
    settings: { backend: { kind: "cwd" }, classifier: { url: server.url, model: "example-decider" } },
    script: ["Noted.", "Still here."],
    steps: [
      STARTED,
      { send: "drop the cache\r" },
      { until: "Noted.", timeout: 30 },
      { send: "/reload\r" },
      STARTED,
      { send: "Still with me after the reload?\r" },
      { until: "Still here.", timeout: 30 },
      { until: "Filed by the decision model (0.83)", timeout: 30 },
      { snap: "after" },
    ],
  });
  assert.equal(
    run.screens.ok,
    true,
    JSON.stringify(run.screens.failed ?? run.screens.error ?? "") + (run.screens.screen ?? []).join("\n"),
  );
  assert.doesNotMatch(run.screens.snapshots.after.join("\n"), /uncaughtException|TypeError/);
  const records = readdirSync(join(run.cwd, "decisions")).filter((f) => f.endsWith(".md"));
  assert.equal(records.length, 1, "filed once");
  assert.match(readFileSync(join(run.cwd, "decisions", records[0]), "utf8"), /^judge_model: "example-decider at /m);
  assert.equal(server.got.filter((g) => g.body.state.message === "drop the cache").length, 1, "asked once");
});
