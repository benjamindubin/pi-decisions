// Real Pi with a decision panel taller than the terminal, in one profile at two terminal sizes: the prose scrolls, the
// frame stays visible and the answer is filed. test/helpers/terminal.mjs holds the steps and the checks.
import { scrollTests } from "../helpers/terminal.mjs";

scrollTests("installed-regular");
