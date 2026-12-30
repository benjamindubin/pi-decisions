# pi-decisions

When an agent in Pi needs a decision, it asks in a panel above where you type, with a few options and its recommendation. You pick an option or type an answer. The agent does not wait: it continues other work or ends its turn.

![The question panel: it asks which storage the cache should use, recommends Memory, and also offers Disk, your own answer, an explanation or a chat](docs/question-panel.png)

Each answer is also saved as a decision record: a Markdown file with the question and exactly what you picked or typed. The agent never writes your answer for you. It can add its reading of your answer, in a separate section marked as written by an agent.

- **A short form.** Up to four questions, each with two to four options. You can also type an answer, add a note, ask for an explanation, or talk it over in chat.
- **No timeout.** The panel stays until you answer or close it.
- **Answer later.** Reopen or answer a waiting question.
- **Proof it was saved.** Each save reads the record back and reports its location, size and SHA-256.
- **A decision model, if you name one.** This is a small model that answers a yes-or-no question with a probability. It is off until you name one in the [settings](docs/settings.md#the-decision-model). It then judges each message you type, in the background, and files the ones it calls a decision. It asks nobody, and tells the agent nothing.
- **Claude Code too.** With setup's hooks, `/decide`, `/answer`, `/decisions` and the decision model work in Claude Code. The question panel and `/question` work in Pi only.

## What it needs

- macOS or Linux. On Windows, use WSL.
- [Pi](https://pi.dev) 1.5.0 or later.
- Node 22.19 or later.
- Git, to clone this repository for setup.

## Install

```sh
pi install npm:pi-decisions
```

Then start Pi, or `/reload` a running one. The question panel and the commands in Pi work now. Each decision is saved in a `decisions` folder inside the folder you work in.

Run setup as well to save decisions somewhere else, to use them in Claude Code, or to have the `pi-decisions` command:

```sh
git clone https://github.com/benjamindubin/pi-decisions.git
cd pi-decisions
script/setup
```

Setup asks where to save decision records:

1. **A `decisions` folder inside whichever folder you work in.** This is the default.
2. **One folder you name**, for every project.
3. **A script you name**, which receives each record and saves it. [Saving records with a script](docs/backend.md) describes what the script gets and what it prints.

When Claude Code is installed, interactive setup also asks whether to add two hooks to its settings and three command files to its commands folder. `script/setup --claude-code` adds them without asking, and `--restore-claude-code` takes back what setup added. [Settings](docs/settings.md#claude-code) explains `--forget-claude-code`, for when you changed them by hand and the restore cannot finish.

If you already ran `pi install npm:pi-decisions`, setup keeps that installation. Otherwise, Pi loads the package from this folder. The `pi-decisions` command always runs from it, so keep the folder in place.

Setup links the command into `~/.local/bin`. Add that folder to your `PATH` if needed. When setup has worked, its last line is `pi-decisions is installed.` Then start Pi, or `/reload` a running one.

To answer setup's questions again, run `script/setup --reconfigure`. To see what is installed, run `script/setup --check`. To answer from a file, run `script/setup --answers FILE`. `script/setup --help` or `-h` lists every flag. [Settings](docs/settings.md) describes the settings and answers files.

## Use

In Pi, type a request such as "Ask me how to store the cache before you build it". The agent can also ask on its own. Questions appear in a panel labeled DECISION above the prompt. When the panel opens, your keys go to it, and the prompt keeps what you had typed. The panel's bottom row shows the main keys.

To write to the agent without answering, start typing while an option is selected. Your words go to the prompt, and the panel stays open. If they start with a space or 1 to 9, press ↓ from the panel's last row first, or click the prompt. ↑ from a one-line prompt returns you to the panel.

When you answer, the answer starts a new turn if the agent is idle, or reaches the running turn before it ends.

Esc closes the panel and leaves a reminder line above the prompt that says how to bring it back. Use `/answer Use the disk cache` to answer it in your own words, or `/question` to open it again. Use `/decide` to record an unasked decision.

In Claude Code, `/decide`, `/answer` and `/decisions` never reach the agent. Claude Code shows the prompt as blocked, with one line saying where the record went, and `/answer` records the agent's last message as the question ([reference](docs/reference.md#claude-code)).

| Command or key | What it does |
| --- | --- |
| `↑ ↓` | Move between the rows of a question. Moving onto "Type your own answer" puts the cursor in it. ↓ from the last row, or on the review page, moves you to the prompt, and so does a click on the prompt. ↑ from a one-line prompt, or a click on the panel, moves you back. On the review page, ↑ goes back to the last question. |
| `Space` | On a question that lets you choose several options, mark or unmark the selected option. |
| `Enter` | Answer with the selected row: an option, Explain, or chatting instead. While typing, finish. On the review page, submit. |
| `← →` | With several questions, move between them and the review page after the last one. |
| `1-9` | Select the row with that number. On the review page, go back to that question. |
| `Tab` | Add a note to your answer. While typing a note, stop. |
| `Esc` | Close the panel, from any row or field. Nothing is filed or sent, the agent's turn goes on, and the question waits set aside with anything you typed. While you are in the prompt, Esc is Pi's. |
| `Backspace` | While typing, delete the last character. |
| `PageUp or PageDown` | Scroll a tall panel up or down when it does not fit on screen. In Pi's fullscreen mode, the mouse wheel over the panel scrolls it too. |
| `Option+D or Alt+D` | Bring back the panel set aside most recently, as you left it: Option+D on a Mac, Alt+D elsewhere. From the prompt, move back to a panel still drawn. Otherwise the prompt gets the key as usual. |
| `/question` | Go to the open panel. With none open, bring back the last question's panel. |
| `/question N` | Bring back the panel of the question numbered N in the list /decisions shows. |
| `/answer TEXT` | Answer the question on screen, or else the last one, in your own words. They are filed and sent to the agent. |
| `/decide TEXT` | File your words as a decision that answers no question, and tell the agent. |
| `/decisions` | List this session's decisions and how each was filed, then the questions still waiting, numbered. |
| `/decisions retry` | File again, under the same ids, the decisions whose save failed. |
| `/decisions remove N` | Move record N that the decision model filed, as /decisions numbers it, into a removed folder beside it, and say where. |
| `pi-decisions --version` | Print the version of pi-decisions. |
| `pi-decisions file-transcript` | File a message you typed in a Claude Code session, read from its transcript. |
| `--transcript FILE` | The Claude Code transcript to read. Required. |
| `--message UUID` | The `uuid` of the message to file. Required. |
| `--title TEXT` | Name the record. |
| `--project NAME` | Label the record's project. |
| `--vault NAME` | Label the record with the vault it belongs to, when it belongs to no project. A vault is a named collection of notes. It is only a label: the record is saved where your settings say. |
| `--work ID` | Label the record with your own ID for the task or ticket the decision affects. |
| `pi-decisions close` | Close a form once all its open questions are settled elsewhere, in every saved Pi session on this computer. |
| `--form ID` | The ID of the form to close, such as f-1a2b3c. Required. |
| `--reference TEXT` | The decision or record that settled its questions. Required. |

- The last question is the one the agent asked most recently, of those not on screen or waiting their turn. [Answering later](docs/reference.md#answering-later) says what `/answer` does when that question is already answered or its form has several left.
- Explain sets the question aside and asks the agent to explain it again, with the separate `wait-what` skill if you have installed it. The panel comes back when the agent's turn ends, unless you stop that turn.
- One panel is on screen at a time. Other questions wait their turn.
- A question set aside survives reload, restart and resume, including the row you left and any words you typed. If it was settled elsewhere, the asking agent can close it without recording an answer. From any other session, use `pi-decisions close`.
- After you answer, a card shows your answers and whether each record was saved. Click it, or press Ctrl+O, for the background, the whole question, and where the record went.
- A save that fails is tried twice more. If it still fails, you are told once, and `/decisions retry` files it again.

[Reference](docs/reference.md#claude-code-transcripts) says how to find a Claude Code transcript and a message's `uuid` for `file-transcript`.

Other Pi packages can ask questions here, or show yours in a phone app. [For package authors](docs/for-package-authors.md) describes the events.

## Limits

- In Pi's regular mode, another package's dialog gets no keys until you move to the prompt or press Esc.
- Clicks reach the panel only in Pi's default fullscreen mode.
- A package that adds a panel above the prompt while a question is open puts its panel between the question and the prompt.
- pi-decisions tells Pi that it draws its own frame. A theme that frames such tools anyway frames the question twice.
- The decision model misses some decisions, mostly a ruling inside a long message. Type `/decide` to be sure.
- In Claude Code, the agent hears of `/decide` and `/answer` with your next prompt.
- In Claude Code, the decision model must be an endpoint.
- In Claude Code, a prompt from `claude -p`, or one queued while the agent works, is not judged.
- A Claude Code command of yours named `/decide`, `/answer` or `/decisions` no longer runs.

## Run the tests

```sh
script/test
script/test --installed
```

`script/test` runs the static checks and the unit tests. `--installed` also runs the real Pi, alone and with every package Pi has installed, and the real Claude Code. It skips what needs a missing program and names each skipped file. [Test dependencies](docs/reference.md#test-dependencies) lists what the tests download.

## Uninstall

```sh
script/setup --uninstall
```

This removes what setup installed: the Pi package, the `pi-decisions` link, the Claude Code changes and the settings. Add `--keep-settings` to keep the settings. Decision records stay where they were saved.

If you installed from npm, run `pi remove npm:pi-decisions` after that. If you never ran setup, run only that command.

## Works well with

Each of these is optional, and none of them needs pi-decisions.

- [pi-midnight](https://github.com/benjamindubin/pi-midnight) replaces Pi's footer with a model line and a status line. It has two themes, Midnight (dark) and Zenith (light), which frame tool results in expandable cards. The DECISION label takes the color of the status label unless you set a separate decision color ([reference](docs/reference.md#the-decision-labels-color-on-each-theme)).
- [agent-projects](https://github.com/benjamindubin/agent-projects) gives each project one folder of Markdown files. Decisions can go into the project they belong to ([how](docs/backend.md#file-into-projects-with-agent-projects)).
