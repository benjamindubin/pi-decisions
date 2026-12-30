// decision_ask keeps the open form in the session before a panel opens. When Pi cannot keep it, no panel opens, since
// its answer could not be delivered, and the agent is told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OPEN_ENTRY } from "../../lib/desk.mjs";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

test("decision_ask opens no panel and says so when the session cannot keep the form", async () => {
  const f = instance(session(), { refuse: (type) => type === OPEN_ENTRY });
  const said = await f.tools
    .get("decision_ask")
    .execute("kept-1", { questions: [STORAGE] }, undefined, undefined, f.ctx)
    .catch((/** @type {Error} */ error) => ({ threw: error.message }));
  await settle();
  assert.equal(f.opened(), 0, "no panel opened");
  assert.deepEqual(said, {
    content: [{ type: "text", text: "Not asked: Pi could not keep the form in this session." }],
    details: { asked: false },
  });
  f.stop();
});
