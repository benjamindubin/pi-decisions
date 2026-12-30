// Real Pi in a pseudo-terminal, with a scripted model that asks one question, on stock Pi with only this package and
// with every installed package beside it. Each run picks the second option with the keyboard, then checks the model
// received exactly that answer and the record was filed in ./decisions.
import { test } from "node:test";
import { check, missing, runPi } from "../helpers/terminal.mjs";

test("on stock Pi alone, the person's pick reaches the model and is filed", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  check(await runPi({ withInstalled: false, captureName: "stock-pi" }));
});

test("with every installed Pi package beside it, the person's pick reaches the model and is filed", {
  skip: missing.length ? `needs ${missing.join(", ")}` : false,
}, async () => {
  check(await runPi({ withInstalled: true, captureName: "all-extensions" }));
});
