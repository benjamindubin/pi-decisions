// Seed a session with one previously asked form closed without an answer. The real extension restores it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Desk, OPEN_ENTRY } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";

export default function settledSession(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.sessionManager.getEntries().some((entry) => entry.type === "custom" && entry.customType === OPEN_ENTRY))
      return;
    const checked = checkForm({
      callId: "previous-ask",
      question: "Which storage should the cache use?",
      options: [{ label: "Memory" }, { label: "Disk" }],
      recommended: "Memory",
    });
    if (!checked.ok) throw new Error(checked.reason);
    const data = { form: checked.form };
    pi.appendEntry(OPEN_ENTRY, data);
    const desk = new Desk({
      show: async () => ({ kind: "closed", answers: [] }),
      append: (type, entry) => pi.appendEntry(type, entry),
      backend: () => ({ kind: "cwd" }),
      cwd: () => ctx.cwd,
      source: () => ({}),
      version: "test",
    });
    desk.recover([{ type: "custom", customType: OPEN_ENTRY, data }]);
    if (!desk.closeSettled(checked.form.id, "records/cache-storage.md", () => false))
      throw new Error("the fixture form was not closed");
  });
}
