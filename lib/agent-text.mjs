// What the agent is told, in Pi and in Claude Code alike. The wording is in prompts/agent.json. A text about a filed
// decision gives the person's words and says the filing is done, so the agent has nothing to file.
import { readFileSync } from "node:fs";
import { pickedChanges } from "./changes.mjs";
import { fill } from "./messages.mjs";

const TEXTS = JSON.parse(readFileSync(new URL("../prompts/agent.json", import.meta.url), "utf8"));

/**
 * The text for the agent under `key`, with its {name} placeholders filled. Throws for an unknown key or a missing value.
 * @param {string} key
 * @param {Record<string, unknown>} [values]
 */
export function agentText(key, values = {}) {
  if (!Object.hasOwn(TEXTS, key)) throw new Error(`no agent text ${key}`);
  return fill(TEXTS[key], values, key);
}

/**
 * What the agent reads about links to older decisions after an answer: what the picked options saved, and after the
 * person's own words, that nothing is linked and how to link.
 * @param {{ questions: import("./question.mjs").Question[] }} form
 * @param {{ kind: string, answer: string | string[] | null }[]} answers
 * @param {string | null} linkCommand
 */
export function linksText(form, answers, linkCommand) {
  const saved = form.questions.flatMap((q, i) => (answers[i] ? pickedChanges(q, answers[i]) : []));
  const links = saved.map((c) =>
    agentText(c.extent === "whole" ? "linkReplaces" : "linkChangesPart", { id: c.decision }),
  );
  const typed = form.questions.filter((_, i) => answers[i]?.kind === "typed");
  const isLeftOut = typed.some((q) => q.options.some((o) => o.changes?.length));
  return [
    links.length ? agentText("linksSaved", { links: links.join(", ") }) : "",
    isLeftOut ? agentText("linksNotSaved") : "",
    typed.length ? linkAfterwards(linkCommand) : "",
  ].join("");
}

/** @param {string | null} command */
const linkAfterwards = (command) => (command ? agentText("linkAfterwards", { command }) : "");

/**
 * What the agent reads when the person files a decision with /decide.
 * @param {string} words
 * @param {string | undefined} decisionId
 * @param {string | null} [linkCommand]
 */
export function decideText(words, decisionId, linkCommand = null) {
  const filing = decisionId ? agentText("decideFiling", { id: decisionId }) : "";
  return `${agentText("decide", { words: JSON.stringify(words) })}${filing}${linkAfterwards(linkCommand)}`;
}

/**
 * What the agent reads in Claude Code when the person answers its last message with /answer.
 * @param {string} words
 * @param {string | undefined} decisionId
 * @param {string | null} [linkCommand]
 */
export function answerCommandText(words, decisionId, linkCommand = null) {
  const filing = decisionId ? agentText("answerCommandFiled", { id: decisionId }) : "";
  return `${agentText("answerCommand", { words: JSON.stringify(words) })}${filing}${linkAfterwards(linkCommand)}`;
}
