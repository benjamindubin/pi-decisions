// Every text this package shows a person is in messages.json, at the root of the package, under a group and a key.
// Code asks for one with msg and gives the values of its {name} placeholders.
import { readFileSync } from "node:fs";

const MESSAGES = JSON.parse(readFileSync(new URL("../messages.json", import.meta.url), "utf8"));

/**
 * A template with each {name} replaced by its value, in one pass, so a value that holds braces is shown as it is.
 * Throws for a placeholder that the call does not name. A named value that turns out undefined, as in a damaged saved
 * entry, is shown as that word, so the panel stays open.
 * @param {string} template
 * @param {Record<string, unknown>} values
 * @param {string} name  what the error calls the template
 */
export function fill(template, values, name) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`no value for {${key}} in ${name}`);
    return String(values[key]);
  });
}

/**
 * The message under `group` and `key`, with its placeholders filled. Throws for an unknown group or key.
 * @param {string} group
 * @param {string} key
 * @param {Record<string, unknown>} [values]
 */
export function msg(group, key, values = {}) {
  const found = Object.hasOwn(MESSAGES, group) && Object.hasOwn(MESSAGES[group], key) ? MESSAGES[group][key] : null;
  if (typeof found !== "string") throw new Error(`no message ${group}.${key}`);
  return fill(found, values, `${group}.${key}`);
}
