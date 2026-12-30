# Reference

The detail behind the [README](../README.md): what the agent can ask, what is kept of an answer, when the agent gets it, how saving works, the decision model, Claude Code, and the record format.

## The agent's tools

| Tool | What it does |
|---|---|
| `decision_ask` | Asks one to four questions as a form in the panel. It has no answer field. |
| `decision_close` | Closes a form in this session using its `formId` and a `reference` that names what settled all its unanswered questions. It changes no decision record. |
| `decision_interpret` | The agent calls it with a decision's id and its own reading of your answer. pi-decisions adds that text to the record, in a separate section marked as written by an agent. Your answer is never changed. |

`decision_ask` is a model-only tool. While active, it stays in the model's tool list when a finder hides callable tools. The model calls it directly, not from a `codemode` script. This applies in any Pi session that loads and enables the tool. Other extensions still ask through the [event bus](for-package-authors.md#asking).

In Pi's terminal, the agent can close its own form once it is set aside or its panel has ended without an answer. It can also close a form another package asked in the same session if the package opted in. That form can be closed on screen, in the queue, or set aside, provided the person has not submitted it.

The session and `/decisions` keep the reference. The tool does not open or verify it. The closure survives a reload, restart, and resume. It does not count as an answer. Claude Code has no corresponding tool.

## Closing a form from outside its session

`pi-decisions close --form ID --reference TEXT` closes a form without opening the session that asked it. It leaves a question from another package alone once you have answered it or chosen "Chat about this instead". It closes every unanswered question on the form, and it cannot close one question alone, so use it only when all of them are settled. Answers already given stay as they are.

A person or an agent can run it in any shell. Unlike `decision_close`, it reaches forms that other sessions asked, and forms another package asked without opting in.

It looks for the form in every session file in Pi's sessions folder on this computer: `PI_CODING_AGENT_SESSION_DIR`, else `sessionDir` in Pi's settings, else `sessions` in Pi's agent folder. It adds one entry to each file where the form still has an unanswered question, and changes no line already there. It files no answer and tells no agent or package.

It prints the form ID and each session it closed as JSON. A session file it cannot read or write is named in an error, the others are still closed, and the exit code is 1. When it closes nothing, the exit code is also 1. If every session file could be read and written, it says whether no session asked that form or the form is already answered or closed.

The form ID is `form_id` in a decision record, and `data.form.id` in the session's `pi-decisions-open` entry.

A session that is open in Pi shows the form until it reloads or starts again. If you answer it there first, your answer is filed and wins over the closure. For a question from another package, choosing "Chat about this instead" there wins too. A copy of the session on another computer is not changed.

## A form

| Part | Rule |
|---|---|
| Questions | One to four, each at most 500 characters by default. `maxQuestionLength` in the settings changes that limit. With more than one question, a review page after the last shows every question and answer whole before you submit. |
| Header | An optional tab label. One longer than 12 Unicode code points is cut to fit and ends in "…". |
| Options | Two to four per question, with the recommended one marked. Each label is at most 200 characters, each description at most 500 characters, and each preview at most 8 KiB. |
| Context | Optional background shown whole above the choices, and again when you open the answered card. |
| Rows of its own | Each question ends with "Type your own answer", "Explain" and "Chat about this instead". Nothing is filed for Explain or a chat. |
| Explain | Sets the question aside and asks the agent to explain what it asks, why now, and what each option changes. The request includes the complete background, option descriptions and recommendation. See [Explain](#explain). |
| Several choices | Press Space or click an option to mark or unmark it. Press Enter to keep the marked choices. A typed answer stands alone or joins the marked choices. Enter after typing adds no option. |
| Note | Tab adds a note to an answer. Typed notes accept at most 2 KiB of UTF-8 text, and typed answers accept at most 4 KiB. Further input is ignored at the byte limit. |
| Typing an answer | Selecting "Type your own answer" puts the cursor in it, with no Enter first. There, letters, the digits and Space are text, ↑ and ↓ leave the row, and what you typed stays when you come back. Esc closes the panel and keeps what you typed. Words typed and not replaced by an option are the question's answer when you submit, Enter or not. |
| A pick and typed words | On a question with one answer, the last thing you did wins: words typed after a pick replace it, and an option picked after typing replaces the words. Erasing the words brings back the option picked before them, or leaves the question unanswered. |
| Typing a note | Tab or Enter stops typing the note. Esc closes the panel and keeps the note, still open. |
| Tall panels | Pi measures the space around the prompt, footer and other widgets. A panel that does not fit scrolls with `PageUp`, `PageDown`, or the fullscreen mouse wheel. Moving between choices or typing brings the selection or cursor into view. Up on the first choice returns to the top. The key hints stay at the bottom. When the panel fits, `PageUp`, `PageDown` and the mouse wheel scroll the conversation. |

Character limits count Unicode code points. Preview, typed-answer and note limits count UTF-8 bytes.

A request is matched by the call that made it, never by its words. A repeat of the same tool call returns the open panel, or the answers already given. A new call with the same words is shown again, because you may answer differently, and its record names the question's revision.

## Explain

Explain asks the agent for plain words and leaves the question open, set aside. `wait-what` is an optional skill that you may have installed. pi-decisions does not include it. When Pi has a skill of that name, the request goes through `/skill:wait-what`. Otherwise, or if Pi refuses that command, the built-in request goes alone. If neither can be sent, pi-decisions tells you and leaves the question on its reminder line.

While Pi compacts, the skill command waits. Answering the question or bringing it back before the command goes cancels that request. Stopping a turn while the command waits does not cancel it, but prevents the panel from returning by itself.

The panel returns when the turn that reads the request ends normally. An earlier turn ending does not bring it back. If another panel is on screen or waiting, the explained question returns after those panels close. Questions explained during the same turn return in order, one at a time.

Stopping the explaining turn or bringing the question back yourself cancels its automatic return. The question stays answerable through Option+D, Alt+D outside macOS, a click on its reminder line, or `/question`, whenever no other panel is open.

## Keys and pasted text

| Input | What the panel does |
|---|---|
| A key press, or a key held down | Acts once for each press or repeat. A terminal that reports key releases, as VS Code's terminal does under the Kitty keyboard protocol, sends a second report when you let go. The panel ignores it. |
| A bracketed paste | Goes into the answer or note you are typing. Otherwise it goes to Pi's prompt, and your keys with it. |
| Text that arrives several characters at once, without paste brackets | Treated as pasted text, as above. Pi passes the panel one character per call, and characters from one read all come in the same moment. A key you press on its own arrives alone and acts as a key. |
| A letter or a sign on an option row or the review page | Goes to Pi's prompt, and your keys with it, so the rest of the sentence follows. `1` to `9` and Space pressed on their own act on the panel. |
| Ctrl+C or Ctrl+D | Goes to Pi. |
| Esc | Closes the panel from any row or field, and sets the question aside behind its reminder line above the prompt. Nothing is filed, and the agent is sent nothing. The panel keeps the press and its release, so Pi's own Esc, which stops the agent's turn, does not act on it. The question comes back as you left it: on the same row, with the answer or note you were typing still open. |

## Moving between the panel and the prompt

| Action | What happens |
|---|---|
| ↓ from a page's last row, or on the review page | Your keys go to the prompt. The panel stays on screen, its selection mark turns into a muted `›`, and its bottom row says how to come back. |
| Text typed or pasted while you choose | Goes to the prompt, and your keys with it, as with ↓ from the last row. |
| Writing and sending a message in the prompt | The panel stays open, and the agent gets your message. The question stays unanswered. |
| ↑ in the prompt | Returns your keys to the panel, on the row you left, when the prompt's text is on one line or empty. Pi tells a package the prompt's text but not its cursor, so with a draft of several lines ↑ moves within the draft. While Pi shows its list of completions, ↑ moves in the list. |
| Option+D (Alt+D outside macOS) in the prompt | Returns your keys to the panel, whatever the draft. |
| A left press on the panel | Returns your keys to the panel and selects the row. On a question that allows several choices, pressing an option also marks or unmarks it. |
| A left click on the prompt | Your keys go to the prompt, as with ↓ from the last row. The click also reaches Pi's prompt, which places its cursor there. |
| A click on the conversation, a right click, a wheel turn, or a drag that starts outside the panel | Leaves your keys where they are. |
| Bringing the panel back after it was set aside | It comes back with your keys, on the row you left, with any words you typed in "Type your own answer" or the note, and with the field you were typing in still open. This holds after `/reload`, a restart of Pi and a resumed session too. A panel on screen when Pi stops comes back set aside, in the same place. |

Clicks reach Pi only in its fullscreen mode, the default. In regular mode the click rows above do nothing, and another package's dialog gets no keys until you move to the prompt or press Esc.

In fullscreen mode your keys go wherever Pi's focus is. The panel has them while Pi's focus is on the panel, and Pi's prompt takes the focus on a left click. Another package's dialog that takes Pi's focus has your keys until it gives the focus back, and ↑ and Option+D (Alt+D outside macOS) go to it. The panel takes Pi's focus from a dialog only when you press on the panel or bring it back with Option+D or a click on its line.

## The DECISION label's color on each theme

The DECISION label, the selected option's row, the current question's tab and the answers on the review page take the package's color. Everything else takes the active theme's colors. The open panel stays pinned above the prompt and has the theme's muted outline. An answered card scrolls with the conversation and has the theme's card outline, `borderMuted`. On a light theme whose `borderMuted` is too faint on white, the card outline is the theme's muted color.

| Theme | The package's color |
|---|---|
| A theme with `activity.pi-decisions` in its `vars` | The color chosen for decisions. It takes precedence over the shared header color. |
| A theme with `activity.header` but no decision color | The shared header color. |
| A dark theme with neither color, such as Pi's `dark` | White, `#FFFFFF`. |
| A light theme with neither color, such as Pi's `light` | Black, `#000000`. |

In Pi's terminal interface, short info replies (such as `/question`, `/answer`, `/decide`, or a one-line `/decisions` result) appear as one row with `i`, `DECISION:` and the text. Its background is the theme's color for a tool that is still running (`toolPendingBg`). Click a row that was cut short, or press Ctrl+O, to expand it. Multi-line info replies (such as a multi-line `/decisions` list) appear on the same background as a card with a border, which opens and closes. Warnings and errors stay Pi's own notices.

## What is kept of an answer

| How you answered | What the record holds |
|---|---|
| Picked an option | The option's label, or the labels you marked. |
| Typed in the panel | Your words, with spaces at either end trimmed and pasted line breaks turned into spaces. |
| On another display, such as a phone app | The option's label, or the labels you marked, or your words with spaces at either end trimmed. A note you typed in the panel before that goes with them. `source_answered_on` names the display. |
| `/answer TEXT` or `/decide TEXT` | Your words exactly as Pi or Claude Code passes them, spaces, tabs and line breaks included. Only line breaks at the end are dropped. Claude Code's interactive screen turns a tab into spaces and drops spaces at the end of the prompt before the hook sees it. `claude -p` passes the prompt as typed. |
| A message the decision model filed | Your message exactly as you typed it. |
| A note | Your words, with spaces at either end trimmed and pasted line breaks turned into spaces. An empty note is stored as `none`. When `/answer TEXT` answers a question set aside, the note you typed in its panel is filed and sent with your words. |

## Answering later

A question the agent asked stays answerable after its panel goes away, however it went: set aside with Esc, or left with "Chat about this instead". A question left unanswered on a form's review page stays answerable too. A question another package asked stays answerable only while it is set aside.

| Situation | `/answer TEXT` | `/question` |
|---|---|---|
| The last question has one question unanswered | Files your words as its record and sends them to the agent. Your words replace any answer its set-aside panel held, and a note typed there goes with them. | Brings back its panel. |
| The last question's form has several unanswered | Files nothing and opens the panel. | Brings back its panel. |
| The last question is already answered | Says so, shows the answer and files nothing. It never moves on to an older question. | Says so and shows the answer. |
| The last question was closed because it was settled elsewhere | Says how it was closed, names the reference and files nothing. | Says the same. |
| No question waiting | Suggests `/decide`. | Says so. |

The last question is the one the agent asked most recently, of those whose panel is not on screen or waiting its turn. A form brought back with `/question` after its panel ended without every answer, by "Chat about this instead" or a submit with questions left unanswered, shows only its questions still unanswered.

A question set aside while another panel is open shows "after this panel" on its line: answer or close that panel first.

While a panel is open, these commands act on it. `/answer TEXT` answers its question, and with several questions it files nothing and returns your keys to the panel. `/question` returns your keys to the panel. `/question N` sets that panel aside and shows question N.

`/decide TEXT` writes a record in the same format and to the same place as an answer. The record says no question was asked, its `answer_kind` is `"volunteered"`, and its title is the first line of your words.

## When the agent gets an answer

`decision_ask` returns at once, with the form open in the panel. The tool's result tells the agent that the answer comes later as a message, and to go on with work that does not depend on it or end its turn. The tool has no setting that makes it wait. A call that still sends the old `blocking` field is accepted, and the field is ignored.

| What the session is doing when you answer | How the answer arrives |
|---|---|
| Idle | It starts a new turn. |
| Running a turn | A steering message, which the turn reads before it ends. |
| Compacting, whatever started it, or summarizing a branch | Held until that ends and Pi takes messages again, then sent as above, in the order you answered. A message you typed during the compaction goes first: the answer waits until your message is in the conversation. A failed compaction, and a reload during one, lose nothing. If Pi stays busy for ten minutes, a notice says an answer is waiting, and it goes when the next turn ends or the session starts again. |
| Running a turn you then stop with Esc, before the turn read the answer | Added to the conversation without starting a turn. The agent reads it on its next turn, and a notice tells you so. |
| Started again after a reload, a restart or a resume, with the answer never read | Sent once more, as above. |

The same holds for an answer given with `/answer` or in a panel brought back with `/question`, and for `/decide`. Each answer reaches the agent once: the session keeps it until Pi records that the agent read it.

Outside Pi's terminal interface, as in print mode, `decision_ask` asks nothing and returns at once. Every tool stops on Pi's abort signal: `decision_interpret` stopped during a save returns at once, and the save goes on.

Answers, open questions and where you left each panel are kept in the session, so they survive `/reload`, a restart of Pi and a resumed session. An Explain still waiting for its turn to end does not survive them: after one, the question waits on its line until you bring it back. A session with no message in it yet is kept in memory until its first message. If Pi quits before then, the record is still filed, but the session forgets it.

## Saving

| Step | What happens |
|---|---|
| Start | Saving starts the moment you submit, and never delays the answer. |
| Receipt | Each save returns the record's location, size and SHA-256, read back after writing. A missing receipt, or one that does not match the bytes sent, counts as not saved. |
| Retries | A failed save is tried again after 2 and then 8 seconds. Adding an interpretation to a saved record is tried once, and `/decisions retry` tries it again. A script attempt can also take up to its time limit, 30 seconds unless [the settings](settings.md) say otherwise. |
| Failure | After the retries, you are told once for the whole form, and the agent on its next turn. `/decisions retry` files every failed record again under the same id. |
| Restart | An answer not yet saved when Pi stopped is filed again from the session when Pi starts, under the same id. |

In Claude Code, `/decide` and `/answer` try once, and a failed record waits in a private file for `/decisions retry` ([Claude Code](#claude-code)).

## The decision model

When the `classifier` setting names a decision model, pi-decisions asks it about each message you type, in Pi and in Claude Code, by one rule (`lib/judge.mjs`). A decision model answers closed questions with probabilities and writes no text.

| Step | What happens |
|---|---|
| Which messages | A message you typed at the prompt, with words in it, that does not start with `/`. Not a tool result, a subagent's message, a message an extension sent, or a command. In Claude Code, the message's transcript entry must pass the rule `file-transcript` uses. |
| What the model reads | Your message, its first 4,000 characters, and the agent's last text before it, its last 1,500 characters. The question and its definition of a decision are in `prompts/is-decision.json`. |
| When | In the background, after your message has gone on. Your message never waits for it. |
| Yes | A probability at or above `decisionCutoff` files your message, verbatim, through the backend. The record holds the agent's text before it as the question it answers. |
| No | Nothing is filed and nothing is shown. |
| No answer | A model that cannot be reached, answers with an error, takes longer than `classifierTimeoutMs`, or gives something that is not a probability files nothing. You see one line saying so, once per session. Nothing is retried, and the message is not judged again after a reload. |
| Once | Each message is judged once and filed at most once. A message is known by where it was typed, never by its words: two messages that both say "approved" are two decisions. `/decide`, `/answer` and the panel are never put to the model. |

Nobody is asked whether a message is a decision: not you, not the agent. The agent is told nothing about what the decision model files, not even a failed save. A message the model misses stays unfiled. Type `/decide` to file it.

For a model in Pi, pi-decisions calls Pi's classifier interface (`ctx.modelRegistry.classify`).

A System One endpoint is a server that offers the System One API, which answers closed questions about a text with probabilities. It takes a `POST` at `/systemone` below the `url` in your settings. With `http://127.0.0.1:8080/v1`, that is `http://127.0.0.1:8080/v1/systemone`. The server must accept this request:

```
POST <url>/systemone
Content-Type: application/json
Authorization: Bearer local
x-classifier-token: <the token, only when one is set>

{"model": "<model>", "state": {"message": "...", "assistant_before": "..."}, "questions": {"is-decision": {"type": "noul", "instructions": "...", "criteria": {"true": "...", "false": "..."}}}}
```

It must answer with a success status and this JSON:

```json
{"answers": {"is-decision": {"type": "noul", "noul": 0.73}}}
```

`noul` is System One's name for a yes-or-no question. In the answer, the `noul` field holds the probability of yes, from 0 to 1. A redirect, an error status or an answer in any other form counts as no answer.

llama.cpp serves this API at `/v1/systemone` for decision models. `Bearer local` is a fixed placeholder for a local server, which needs no key.

In Pi, each judgment is kept in the session when you type the message and again when it ends. A judgment still running at a `/reload` goes on, whatever the decision model setting is after the reload, and the next instance records its outcome, so the model is asked once. The record names the model that judged the message. An answer that arrives while another session is open is recorded when you return to its session in the same Pi.

A quit waits up to `quitWaitMs` for judgments and every save, then stops the rest. A message whose judgment the quit stopped has no outcome in the session, so it is judged when the session starts again: a quit never costs a judgment. A save the quit did not wait for is made again at the next start. A judgment that ended, whatever its outcome, is never run again.

When the decision model files a message, a DECISION card in the conversation says "Filed by the decision model" with the probability. `/decisions` marks each such record `judged N` with its probability, and `/decisions remove N` moves record N into a `removed` folder beside it and says where. The record is not deleted. A record a backend script saved cannot be moved by pi-decisions, and `/decisions remove N` says where the script saved it. The backend that saved the record decides this.

## Claude Code

With the hooks setup adds, Claude Code runs `lib/claude-hook.mjs` on each prompt you submit (`UserPromptSubmit`) and each time the agent finishes a turn (`Stop`).

Claude Code's interactive screen answers a command it does not know with "Unknown command" before any hook runs. So setup also adds `decide.md`, `answer.md` and `decisions.md` to Claude Code's commands folder (`~/.claude/commands`, or `commands` in `$CLAUDE_CONFIG_DIR`). With them the screen knows the commands, the hook receives the prompt as you typed it and blocks it, and the file's text is never sent. Each file sets `disable-model-invocation`, so the agent cannot run it. `claude -p` hands an unknown command to the hook as it is, so it needs no file.

Setup writes a command file only where no file of that name is, and only when your yes covered it. A file already there is yours, whatever it holds, even the exact text setup writes. It stays as it is, and the command still reaches the hook, because Claude Code knows it from your file.

The install record holds each file setup wrote, with its text, the files your yes covered, and whether setup made the folder. Setup owns a file only when that record says setup wrote it. When a new version of setup rewrites one of its files, the record names both the old text and the new until the write has succeeded, so a setup stopped or failed in between leaves a file that setup still recognizes.

A restore or uninstall removes a recorded file only while it holds exactly a recorded text, and the folder only when setup made it and it is empty. It prints one line for each file it removed and each file it left, with the file's path. `script/setup --check` reports a command with no file.

A restore names the settings file it changed, by path. When an update rewrites command files setup wrote earlier, setup lists them as updated, apart from any files it added. When you said no, or restored earlier, a run says Claude Code was left unchanged and names `script/setup --claude-code`, which adds the hooks and files later.

A settings file setup creates is indented by two spaces. When the settings file holds JSON that is not an object, such as a list, setup stops, names the file and leaves it as it is.

If the hook cannot run at all, for example after the pi-decisions folder moved, Claude Code sends the file's text to the agent with your words appended. The text says the hook did not run and nothing was filed.

| You type | What happens |
|---|---|
| `/decide TEXT` | TEXT is filed verbatim, even when a decision model setting is not valid. The prompt never reaches the agent: Claude Code shows "UserPromptSubmit operation blocked by hook" and one line with the record's id and place. The agent is told with your next prompt, in the words Pi uses. |
| `/answer TEXT` | The same, with the agent's last message in the transcript recorded as the question TEXT answers. Claude Code has no question panel, so the last question is the agent's last message, whether or not it ended with a question. |
| `/decisions` | Lists the records filed in this Claude Code session, then the ones kept after a failed save, as not filed. A record deleted or changed since its save is listed as missing or changed, as in Pi. The decision model's records are marked `judged N`. Nothing reaches the agent. |
| `/decisions retry` | Files each kept record again, under its own id and with the same bytes, and gives one line for each, in the words Pi uses. A record filed is added to the list and its kept copy is dropped. A record that fails again stays kept. A `/decide` or `/answer` filed this way tells the agent with your next prompt, as a first save does. |
| `/decisions remove N` | Moves judged record N into a `removed` folder beside it and says where. A record still kept, or one deleted or changed since its save, is not moved, and the reply says it is not saved, as in Pi. |
| Any other prompt | Goes on unchanged. With a decision model endpoint set, a separate process judges it as described above. |

A line about a record the decision model filed or failed to file, or about a model that cannot be reached, shows when the agent's turn ends, or with your next prompt. Claude Code shows these lines to you and does not give them to the agent. A line, and a note for the agent, leaves the session's state folder only after the hook has written the response that carries it.

A failed save keeps the record, exactly as it was sent, in `unfiled/<id>.json` in the session's state folder, private to you. The reply to `/decide` or `/answer` says nothing reached the agent and that `/decisions retry` files it. When the state folder cannot keep it, the reply says the record was not kept and why. Pi keeps a failed record in its session instead.

`/decide` and `/answer` try their save once, because Claude Code holds your prompt until the hook replies. Pi tries twice more. A record the decision model judged a decision is saved by the separate judge process, which tries again after 2 and then 8 seconds, as Pi does, and leaves one line if it still fails. Your prompt waits for none of it.

`/decisions retry` claims each kept file by renaming it before the save. When two retries run at once, each record goes to the one whose rename succeeded, so it is filed once. A claim left by a retry whose process has ended is filed by the next retry. A retry that fails gives the file its name back in one step, so a retry stopped at any point leaves one copy. If two copies of a record are there all the same, `/decisions` lists it once, and a retry files it once and removes both.

The hook writes the prompt's event to a file in the session's state folder, written whole and then renamed into place, and starts the judge with that file's path. When the judge cannot start, the hook removes the file.

The judge waits for your prompt's entry in the transcript, the one whose `promptId` matches the prompt, and applies `file-transcript`'s rule to it. When the entry does not appear within `classifierTimeoutMs`, the judgment ends as if the model had not answered. While it waits, the judge reads the transcript again only when the file's size or modification time changed. When Claude Code gives no transcript path, the judge does not wait, and one line says so. A prompt sent with `claude -p` carries no human origin in its entry, so the decision model is not asked about it.

## The record

```markdown
---
schema: "pi-decisions.record.v1"
decision_id: "dec-abcdefabcdef"
date: "2026-11-09"
project: "example"
vault: null
work: "ex-7"
question_id: "q-abcdefabcdefabcd"
question_revision: 1
form_id: "f-abcdefabcdefabcd"
position: null
answer_kind: "option"
answered_at: "2026-11-09T15:04:05.123Z"
affects: ["ex-7"]
captured_by: "pi-decisions 1.0.0"
source_harness: "pi"
source_session: "..."
source_session_file: "..."
source_tool_call_id: "..."
source_entry_id: "..."
---

# Which storage should the cache use?

## Question

> Which storage should the cache use?

- **Memory** (recommended): fastest, lost on restart
- **Disk**: survives a restart

## Owner's answer (verbatim, captured)

> Memory

Note: none
```

| Part | Rule |
|---|---|
| Front matter | Each line is `key: <JSON>`: strings, numbers, null and flat lists only. |
| `answer_kind` | `"option"` for options picked, `"typed"` when the answer includes typed words, `"volunteered"` for `/decide`. |
| `filed_by`, `judge_model`, `judge_probability` | Only in a record the decision model filed: `"decision model"`, the model as the settings name it, and its probability of yes. A line above your words says the decision model filed it and nobody asked for it. |
| `source_*` | Where the answer came from. The list below names each field. |
| `affects` | The work id, when the question names one. |
| `vault` | The vault, a named collection of notes, that a decision belongs to when it belongs to no project. A question or `--vault` names it. It is only a label: the record is saved where your settings say. |
| File name | The date (or `undated`), a short slug of the title and the id, then `.md`. Each part holds only lower-case letters, digits and hyphens. |
| Quoting | The question, its context, your answer and any interpretation are quoted, and later lines of an option, a header or a note are indented, so no text can read as a heading. |
| Interpretation | Added at the end under `## Interpretation (agent-written, not the owner's words)`, with the line `Written by <who> at <ISO time>.` above the quoted text. The list below says what `<who>` is. The record before it stays byte for byte, except that its final line breaks become one blank line. |

A record has only the `source_*` fields that apply to it.

| Field | What it names |
|---|---|
| `source_harness` | The program you answered in: `"pi"` or `"claude-code"`. |
| `source_session`, `source_session_file` | The session, and in Pi its file. |
| `source_tool_call_id`, `source_request_id` | The agent's tool call, or another package's request, that asked the question. |
| `source_entry_id` | The entry in Pi's session that holds the tool call. |
| `source_command` | The command you typed, such as `/decide`. |
| `source_answered_on` | The other display you answered on. |
| `source_judge_id` | The message in Pi that the decision model filed. |
| `source_transcript`, `source_message`, `source_prompt_id` | The Claude Code transcript, and the message or prompt in it. |

`<who>` names the writer of an interpretation:

- It is the model's company by its official name, then the model's id, such as `Example Corp example-model`. The company comes from the model's id, or else from the provider's id.
- When the provider has a name other than that company's, `through <name>` follows. The name is the official name of the company the provider's id names, or else the name the provider registered with Pi.
- With no company known for the model, it is the model's id without a company, such as `example-model` or `example-model through Example Router`.
- With no model known, it is `an agent`.
- It never holds the provider's id, such as a subscription's.
- It is cut to 120 characters.

## Claude Code transcripts

Claude Code keeps each session's transcript in `~/.claude/projects/`, or in `projects/` inside `$CLAUDE_CONFIG_DIR` when that is set. The file is in a folder named after the session's working folder with every character that is not a letter or a digit turned into `-`. For example, `/work/my_app` becomes `-work-my-app`. Take the folder whose name matches most closely.

The file is `<session id>.jsonl`, and the newest file there is usually the session you are in. Each line is one entry, and its `uuid` field names it. To find a message you typed, search the file for its words, for example `grep -n "ship today" <file>`, and read the `uuid` on that line.

`pi-decisions file-transcript` files only a message you typed at the prompt or queued while the agent worked. It refuses tool results, including answers picked or typed in Claude Code's own question tool, the agent's text and subagent messages. A refusal writes no record and says why. It reads the transcript and never changes it.

## Uninstall

When setup installed the Pi package and Pi cannot be run, or Pi fails to remove the package and its package list still names it or cannot be read, `script/setup --uninstall` keeps the link, the settings and its install record. It says what could not be undone and exits with an error. An install made while Pi was not installed has no package to remove, so its uninstall removes the link and the record whether Pi runs or not.

`script/setup --help`, or `-h`, prints every flag and changes nothing. A flag or word setup does not know is named with the usage, exits with an error and changes nothing. So does `--answers` with no file name.

Restore and uninstall first read Claude Code's settings file. If it cannot be read, they name it, change nothing and exit with an error. Fix the file and run the command again, or run `script/setup --forget-claude-code`.

Uninstall removes the Pi package from the folder setup installed it from, even when your checkout has since moved.

Uninstall removes the `pi-decisions` link while it still leads where setup made it lead, also when you run it from another checkout. Any other link stays, also one that you made to the same command.

## Test dependencies

Run one file with `script/test --only test/unit/script-test.test.mjs`.

The tests use uv to fetch Ruff 0.17.2, mypy 2.4.0, Bandit 1.9.4 and pyte 0.8.2. Plain `script/test` needs Ruff, mypy and Bandit, and `--installed` adds pyte. The first run of either needs its packages in a cache or network access to fetch them.

In a fresh clone, `script/test` first runs `npm ci` for the development packages in `package-lock.json`. When Semgrep and curl are installed, each run of the checks also downloads three Semgrep rule packs from semgrep.dev. Without a network, the Semgrep scan is reported as skipped, or fails when `CHECK_REQUIRE_ALL=1` is set. `npm ci` needs a network or a filled npm cache.

The test cache is `$XDG_CACHE_HOME/pi-decisions/test-uv`, or `~/.cache/pi-decisions/test-uv` when that variable is unset. Set `UV_CACHE_DIR` to use a prepared cache. With `UV_OFFLINE=1`, uv uses only cached packages.
