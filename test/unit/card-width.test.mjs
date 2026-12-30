// Every row the panel and the answer card draw fits the width it is given, counted in terminal cells, for wide
// characters and every filing state, collapsed and open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth as cells } from "@earendil-works/pi-tui";
import { answerCard, asideLine, PLAIN, press, questionCard, startState } from "../../lib/card.mjs";
import { checkForm } from "../../lib/question.mjs";

/** @param {any} input */
function form(input) {
  const checked = checkForm(input);
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form;
}

const WIDE = form({
  questions: [
    {
      question: "缓存应该使用哪种存储方式？请选择一个最合适的选项 🚀🚀🚀",
      header: "存储",
      options: [
        { label: "内存 🧠 最快", description: "重启后丢失 😢 数据不保留" },
        { label: "磁盘 💾", description: "重启后保留，速度较慢" },
      ],
      recommended: "内存 🧠 最快",
    },
  ],
  context: "缓存保存渲染后的页面，大约一个小时。🙂",
});

const tooWide = (/** @type {string[]} */ lines, /** @type {number} */ width) => lines.filter((l) => cells(l) > width);

test("the open panel fits its width in terminal cells with wide characters, at every width from 12 to 120", () => {
  for (let width = 12; width <= 120; width += 1) {
    const s = startState(WIDE);
    assert.deepEqual(tooWide(questionCard(PLAIN, WIDE, s, width), width), [], `width ${width}`);
    const typing = press(WIDE, press(WIDE, press(WIDE, s, "down").state, "down").state, "enter").state;
    for (const ch of [..."一二三四五六七八九十🙂🙂"]) press(WIDE, typing, ch);
    assert.deepEqual(tooWide(questionCard(PLAIN, WIDE, typing, width), width), [], `typing at width ${width}`);
    assert.deepEqual(
      tooWide([asideLine(PLAIN, WIDE.questions[0].text, width, { waiting: 2 })].flat(), width),
      [],
      `set aside at width ${width}`,
    );
  }
});

test("the answer card fits its width in every filing state, collapsed and open, from 12 to 120 columns", () => {
  const filings = [
    null,
    {
      ok: true,
      location: "/tmp/decisions/2026-11-09-a-very-long-record-file-name-dec-abcdefabcdef.md",
      bytes: 900,
      sha256: "f".repeat(64),
    },
    { ok: false, error: "the store is offline and did not answer in time" },
  ];
  for (let width = 12; width <= 120; width += 1)
    for (const filing of filings)
      for (const kind of ["submitted", "chat", "closed"])
        for (const expanded of [false, true]) {
          const item = {
            kind,
            questions: [
              { text: WIDE.questions[0].text, kind: "option", answer: "内存 🧠 最快", note: "笔记 🙂", filing },
            ],
          };
          assert.deepEqual(
            tooWide(answerCard(PLAIN, item, width, expanded), width),
            [],
            `width ${width}, ${kind}, ${filing ? (filing.ok ? "filed" : "not filed") : "filing"}, ${expanded ? "open" : "collapsed"}`,
          );
        }
});
