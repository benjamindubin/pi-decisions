// What the agent is told, in Pi and in Claude Code alike. The wording is in prompts/agent.json. A text about a filed
// decision gives the person's words and says the filing is done, so the agent has nothing to file. The agent is told
// nothing when the decision model files a message.
import { readFileSync } from "node:fs";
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
 * What the agent reads when the person files a decision with /decide.
 * @param {string} words
 * @param {string | undefined} decisionId
 */
export function decideText(words, decisionId) {
  const filing = decisionId ? agentText("decideFiling", { id: decisionId }) : "";
  return `${agentText("decide", { words: JSON.stringify(words) })}${filing}`;
}

/**
 * What the agent reads in Claude Code when the person answers its last message with /answer.
 * @param {string} words
 * @param {string | undefined} decisionId
 */
export function answerCommandText(words, decisionId) {
  const filing = decisionId ? agentText("answerCommandFiled", { id: decisionId }) : "";
  return `${agentText("answerCommand", { words: JSON.stringify(words) })}${filing}`;
}
