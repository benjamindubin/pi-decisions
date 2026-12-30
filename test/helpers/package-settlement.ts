// A stand-in package that asks over the public event bus and reports only the receipt it actually gets.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function packageSettlement(pi: ExtensionAPI) {
  const request = {
    schema: "decision-request.v1",
    requestId: "test/cache-review",
    from: "example-review",
    settleBySession: true,
    question: "Which storage should the cache use?",
    options: [{ label: "Memory" }, { label: "Disk" }],
    recommended: "Memory",
  };
  type Reply = { requestId?: string; questionId?: string; reference?: string };
  let questionId: string | undefined;
  let reference: string | undefined;
  let answers = 0;
  pi.events.on("decision-request-accepted", (data) => {
    const reply = data as Reply;
    if (reply.requestId === request.requestId) questionId = reply.questionId;
  });
  pi.events.on("decision-settled", (data) => {
    const reply = data as Reply;
    if (reply.requestId === request.requestId) reference = reply.reference;
  });
  pi.events.on("decision-answer", (data) => {
    if ((data as Reply).requestId === request.requestId) answers++;
  });
  pi.registerTool({
    name: "example_review",
    label: "Example review",
    description: "Show a fixture question from a package.",
    parameters: Type.Object({}),
    async execute() {
      pi.events.emit("decision-request", request);
      return { content: [{ type: "text", text: `Package form: ${questionId ?? "missing"}` }], details: {} };
    },
  });
  pi.registerCommand("check-review-receipt", {
    handler: async (args, ctx) => {
      if (args === "replay") {
        reference = undefined;
        pi.events.emit("decision-request", request);
      }
      ctx.ui.notify(`Package receipt: ${reference ?? "missing"}. Answers: ${answers}.`, "info");
    },
  });
}
