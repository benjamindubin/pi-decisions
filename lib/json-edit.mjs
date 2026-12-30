// Edits a JSON file's text in place: it finds the exact span of each key and array item, so a change touches only
// the keys and items it names and leaves every other byte of the file as it was, its spacing, line breaks, key
// order and escapes included. New text follows the indentation the file already uses.

/**
 * @typedef {{ type: "object", start: number, end: number, members: { key: string, start: number, node: Node }[] }
 *   | { type: "array", start: number, end: number, items: Node[] }
 *   | { type: "value", start: number, end: number }} Node
 */

/**
 * Parses JSON text into nodes that carry their spans. Throws on text that is not JSON.
 * @param {string} text
 * @returns {Node}
 */
export function parseSpans(text) {
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const string = () => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  /** @returns {Node} */
  const value = () => {
    ws();
    const start = i;
    if (text[i] === "{") {
      i++;
      /** @type {{ key: string, start: number, node: Node }[]} */
      const members = [];
      ws();
      if (text[i] === "}") {
        i++;
        return { type: "object", start, end: i, members };
      }
      for (;;) {
        ws();
        const keyStart = i;
        const key = string();
        ws();
        if (text[i++] !== ":") throw new Error("expected :");
        members.push({ key, start: keyStart, node: value() });
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "}") {
          i++;
          return { type: "object", start, end: i, members };
        } else throw new Error("expected , or }");
      }
    }
    if (text[i] === "[") {
      i++;
      /** @type {Node[]} */
      const items = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { type: "array", start, end: i, items };
      }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "]") {
          i++;
          return { type: "array", start, end: i, items };
        } else throw new Error("expected , or ]");
      }
    }
    if (text[i] === '"') {
      string();
      return { type: "value", start, end: i };
    }
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (!m) throw new Error(`unexpected character at ${i}`);
    i += m[0].length;
    return { type: "value", start, end: i };
  };
  const root = value();
  ws();
  if (i !== text.length) throw new Error("text after the JSON value");
  return root;
}

/**
 * The file's style: its indentation unit ("" when it is on one line) and what follows a colon.
 * @param {string} text
 */
function styleOf(text) {
  const unit = /\n([ \t]+)\S/.exec(text)?.[1];
  const multiline = text.trim().includes("\n");
  return { unit: unit ?? (multiline ? "  " : ""), colon: /":\s/.test(text) ? ": " : multiline ? ": " : ":" };
}

/**
 * The text of a value written at a depth in the file's style.
 * @param {unknown} value
 * @param {{ unit: string, colon: string }} style
 * @param {number} depth
 */
function render(value, style, depth) {
  if (style.unit === "") return JSON.stringify(value);
  const text = JSON.stringify(value, null, style.unit);
  return text.replace(/\n/g, `\n${style.unit.repeat(depth)}`);
}

/** @param {string} text @param {number} at */
const depthAt = (text, at) => {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < at; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return depth;
};

/**
 * Inserts an entry (a member "key": value, or an array item) at the end of a container node.
 * @param {string} text
 * @param {Node & { type: "object" | "array" }} node
 * @param {string} entry the entry's text, already rendered for the depth inside the container
 */
function append(text, node, entry) {
  const style = styleOf(text);
  const depth = depthAt(text, node.start) + 1;
  const pad = style.unit === "" ? "" : `\n${style.unit.repeat(depth)}`;
  const close = style.unit === "" ? "" : `\n${style.unit.repeat(depth - 1)}`;
  const children = node.type === "object" ? node.members.map((m) => m.node) : node.items;
  if (children.length === 0) return `${text.slice(0, node.start + 1)}${pad}${entry}${close}${text.slice(node.end - 1)}`;
  const last = children[children.length - 1];
  return `${text.slice(0, last.end)},${pad}${entry}${text.slice(last.end)}`;
}

/**
 * Removes one child span from a container, with the comma and space that joined it to its neighbors.
 * @param {string} text
 * @param {Node} node the container
 * @param {number} index
 */
export function removeAt(text, node, index) {
  const spans =
    node.type === "object"
      ? node.members.map((m) => ({ start: m.start, end: m.node.end }))
      : node.type === "array"
        ? node.items.map((n) => ({ start: n.start, end: n.end }))
        : [];
  if (spans.length === 1) return `${text.slice(0, node.start + 1)}${text.slice(node.end - 1)}`;
  if (index > 0) return `${text.slice(0, spans[index - 1].end)}${text.slice(spans[index].end)}`;
  return `${text.slice(0, spans[0].start)}${text.slice(spans[1].start)}`;
}

/**
 * The node at a path of object keys, or undefined.
 * @param {Node} root
 * @param {string[]} path
 */
export function nodeAt(root, path) {
  /** @type {Node | undefined} */
  let node = root;
  for (const key of path) {
    if (node?.type !== "object") return undefined;
    node = node.members.find((m) => m.key === key)?.node;
  }
  return node;
}

/** @param {"object" | "array"} kind @param {string[]} path */
const notThere = (kind, path) => (path.length ? `no ${kind} at ${path.join(".")}` : `the root is not an ${kind}`);

/**
 * Sets a key in the object at path (which must exist) to a value: its old value's text is replaced, or the key is
 * added at the end of the object.
 * @param {string} text
 * @param {string[]} path
 * @param {string} key
 * @param {unknown} value
 */
export function setKey(text, path, key, value) {
  const root = parseSpans(text);
  const object = nodeAt(root, path);
  if (object?.type !== "object") throw new Error(notThere("object", path));
  const style = styleOf(text);
  const depth = depthAt(text, object.start) + 1;
  const member = object.members.find((m) => m.key === key);
  if (member) {
    const rendered = render(value, style, depthAt(text, member.node.start));
    return `${text.slice(0, member.node.start)}${rendered}${text.slice(member.node.end)}`;
  }
  return append(text, object, `${JSON.stringify(key)}${style.colon}${render(value, style, depth)}`);
}

/**
 * Removes a key from the object at path, when it is there.
 * @param {string} text
 * @param {string[]} path
 * @param {string} key
 */
export function removeKey(text, path, key) {
  const object = nodeAt(parseSpans(text), path);
  if (object?.type !== "object") return text;
  const index = object.members.findIndex((m) => m.key === key);
  return index < 0 ? text : removeAt(text, object, index);
}

/**
 * Appends an item to the array at path (which must exist).
 * @param {string} text
 * @param {string[]} path
 * @param {unknown} value
 */
export function appendItem(text, path, value) {
  const array = nodeAt(parseSpans(text), path);
  if (array?.type !== "array") throw new Error(notThere("array", path));
  const style = styleOf(text);
  return append(text, array, render(value, style, depthAt(text, array.start) + 1));
}
