# For package authors

A Pi package can ask the person a question in the pi-decisions panel without importing it. Everything goes over Pi's event bus, `pi.events`. Pi runs event handlers synchronously, so the first reply arrives before `emit` returns. When nothing replies, pi-decisions is not installed, and the package keeps its own behavior.

For the script backend's JSON request, receipt, and `PI_SESSION_ID` environment variable, see [Saving records with a script](backend.md).

## Presence

Emit `decision-capabilities-request` with `{ "schema": "decision-capabilities-request.v1" }`. pi-decisions replies on `decision-capabilities`:

```json
{ "schema": "decision-capabilities.v1", "version": "1.0.0", "accepts": ["decision-request.v1"], "settleBySession": true }
```

## Asking

Write one self-contained question in plain words. Name the subject rather than relying on the background to explain "it". Put supporting facts and the reason for the recommendation in `context`. Each option's `description` says what changes in practice, including when nothing changes today. Explain unfamiliar terms and leave out internal identifiers the person cannot use.

Emit `decision-request`. `requestId` and `schema` are compared exactly as sent. The other text fields, except `preview`, are trimmed of spaces at either end. Counts are in characters unless the table says otherwise.

| Field | Type | Value, and what happens otherwise |
|---|---|---|
| `requestId` | string, not blank | your id for the request, matched exactly: `"r-1"` and `"r-1 "` are two requests. A request whose `requestId` is missing, not a string, or empty or only spaces gets no reply of any kind, not even a refusal. |
| `schema` | string | `"decision-request.v1"`, exactly. Any other value, spaces included, is refused with the reason `unsupported schema <value>`. |
| `from` | string, optional | your package's name. The agent is told it when the person asks for an explanation. When it is missing, not a string, empty or only spaces, or the word `model`, the agent is told the question is its own. |
| `question` | string, not empty | one question, at most 500 characters by default. `maxQuestionLength` in the settings changes that limit. Missing, empty or not a string: refused, `the question is empty`. Longer than the limit: refused, naming the limit and `context`. |
| `header` | string, optional | a short label for the question. The panel shows it as the question's tab when a form has several questions, and the record shows it above the question. Longer than 12 characters: cut to fit, ending in "…". Not a string: left out. |
| `options` | list of objects | two to four. Any other number, or not a list: refused, with the reason naming the rule. |
| `label`, in each option | string, not empty | the choice, at most 200 characters and different from the other labels. Otherwise the request is refused, with the reason naming the rule. |
| `description`, in each option | string, optional | what the choice changes, at most 500 characters. Longer: refused. Not a string: left out. |
| `preview`, in each option | string, optional | text the panel shows below the option while it is selected, such as a code sample. The record keeps it. At most 8 KiB of UTF-8. Larger: refused. Not a string: left out. Only spaces and line breaks at its end are removed. |
| `changes`, in each option | list of objects, optional | up to eight older decisions of the person that picking the option would change. See [Older decisions](#older-decisions). Not a list, or an entry that breaks a rule there: refused, with the reason. |
| `multiSelect` | boolean, optional | With `true`, the person can choose several options. Any other value: one option. |
| `recommended` | string, or list of strings | the label of the option you recommend. With `multiSelect: true`, a list can name several. Missing, not one of the labels, or several labels without `multiSelect`: refused. |
| `context` | string, optional | what the person needs to know. Not a string: left out. |
| `project` | string, optional | the project the decision belongs to. Not a string: left out. |
| `vault` | string, optional | the vault, a named collection of notes, the decision belongs to when it belongs to no project. The record keeps it as a label. Not a string: left out. |
| `work` | string, optional | your id for the work the decision affects. The record keeps it as `work` and in `affects`. Not a string: left out. |
| `settleBySession` | boolean, optional | With `true`, the agent in this session can close the form once it has settled the question elsewhere. Use this only if the capability reply includes `settleBySession: true`. |
| `questions` | list of objects, optional | one to four questions in one form, used instead of a single `question`. Each object has its own `question`, `header`, `options`, `multiSelect` and `recommended`. The same question twice: refused. |
| `blocking` | any | ignored. A question from a package never stops the agent. |

Ask one question in each request. With `questions`, the panel asks them all and files each answer, but your package receives only one `decision-answer`, which holds the first question's answer, and one `decision-filed`.

A request has no answer field. A request with a field named `answer`, `answers`, `selection`, `selected`, `choice`, `response` or `reply`, at any depth, is refused. So is one nested more than 8 levels deep. Any other field the table does not name is ignored. A request that arrives while Pi has no terminal, as in print mode, is refused with the reason `no terminal to show the question in`.

pi-decisions replies at once with one of:

- `decision-request-accepted`: `{ "schema": "decision-request-accepted.v1", "requestId", "questionId" }`. For a package form, `questionId` is the form ID.
- `decision-request-refused`: `{ "schema": "decision-request-refused.v1", "requestId", "reason", "questionId"? }`. The reason `duplicate` comes with the `questionId` of the same request, already open or answered. A request is matched by its `requestId`, never by its words: a new `requestId` with the same question is a new question.
- `decision-settled`: the receipt for a form already closed: an opted-in form closed in this session, or any form closed from outside with `pi-decisions close`. A running session learns of a closure from outside when it reloads or starts again.
- `decision-answer`: the original answer if the person already submitted an opted-in form. Replaying it does not write a record or emit `decision-filed` again.

## Closing a settled form

If you opt in, give the agent in the current session the form ID from the accepted reply. The agent can call `decision_close` with that ID and the reference that settled the question. A submission from the person takes precedence once made.

A form without the opt-in can still be closed with `pi-decisions close`, from outside the session, until the person answers it or chooses "Chat about this instead". That sends your package no event at the time. Once that session has reloaded or started again, the same request gets `decision-settled` as its reply. An answer or a chat the person gives in a session still open wins instead, and stays your outcome.

When the agent closes the form, pi-decisions emits `decision-settled`. It does not emit `decision-answer` or `decision-filed` for the closure.

```json
{ "schema": "decision-settled.v1", "requestId": "...", "questionId": "f-...", "reference": "records/findings.md" }
```

Keep the original `requestId` if you need to recover after a reload or restart. Emitting the same request in that session returns the saved receipt without reopening the form. Repeating an ordinary request with `settleBySession: true` does not change the original form.

## The answer

When the person answers, pi-decisions emits `decision-answer`:

```json
{ "schema": "decision-answer.v1", "requestId": "...", "questionId": "...", "kind": "option", "answer": "Fix now", "note": "" }
```

`kind` says what the person did, and `answer` follows from it:

- `option`: `answer` is the label they picked. For a `multiSelect` question it is one string: the picked labels in the order of the options, joined with a comma and a space, such as `"Lint, Unit tests"`. It is null when the person left the first question of a `questions` form unanswered and answered a later one. `decision-filed` is then about the first question they answered.
- `typed`: `answer` is the words they typed. For a `multiSelect` question, any labels they also picked come first, joined the same way. [What is kept of an answer](reference.md#what-is-kept-of-an-answer) says how typed words are kept.
- `chat`: they chose "Chat about this instead". `answer` is null.
- `closed`: `answer` is null. pi-decisions does not send it today. Handle it as `chat`.

When the record is saved, or saving fails, pi-decisions emits `decision-filed`: `{ "schema": "decision-filed.v1", "requestId", "questionId", "ok", "location"?, "bytes"?, "sha256"?, "error"? }`. A `chat` answer files no record, so no `decision-filed` follows it.

## When the person leaves your question

| What the person does | What your package receives |
|---|---|
| Presses Esc on the panel | Nothing. The question is set aside behind its reminder line above the prompt. |
| Writes to the agent in Pi's prompt | Nothing. The panel stays open. |
| Chooses Explain | Nothing. The question is set aside, and the agent is asked to explain it. |
| Opens another question with `/question N` | Nothing. The question is set aside. |
| Chooses "Chat about this instead" | `decision-answer` of kind `chat`. The question is closed, and no command can answer it. |
| Runs `/reload`, restarts Pi, resumes the session, or quits Pi | Nothing. When the session starts again, the question comes back set aside. |

A question set aside stays open. The person can bring it back with Option+D (Alt+D outside macOS), a click on its line or `/question`, and answer it in the panel, or answer it with `/answer TEXT`. Either way you receive `decision-answer` and then `decision-filed`, under the original `requestId`, even after a reload or a restart. Subscribe to both again at your package's start, and match an answer by its `requestId`. A question left in a session that is never resumed is never answered.

pi-decisions sends no event when a question is set aside or brought back. Your package cannot tell a question set aside from one still on screen. Treat either `decision-answer` or `decision-settled` as the end of the form.

## Showing the questions somewhere else

A display, such as a phone app, can show a session's open questions and send back what the person chose there. Several displays can follow one session.

Emit `decision-forms-request` with `{ "schema": "decision-forms-request.v1" }`. pi-decisions replies on `decision-forms`, and sends the whole list again each time a question opens or ends:

```json
{
  "schema": "decision-forms.v1",
  "sessionId": "...",
  "forms": [
    {
      "id": "f-...",
      "context": "The cache holds rendered pages.",
      "project": "example",
      "questions": [
        {
          "id": "q-...",
          "header": "Storage",
          "text": "Which storage should the cache use?",
          "options": [{ "label": "Memory", "description": "fastest, lost on restart", "preview": "" }, { "label": "Disk", "description": "", "preview": "" }],
          "recommended": ["Memory"],
          "multiSelect": false
        }
      ]
    }
  ]
}
```

The list holds every question on screen, set aside or waiting its turn, oldest first. `project` is null when the question names none. An empty `forms` means nothing is open. A form brought back with `/question` holds only its unanswered questions.

When the person answers, emit `decision-form-answer`:

```json
{
  "schema": "decision-form-answer.v1",
  "formId": "f-...",
  "answeredOn": "example-phone-app",
  "answers": [{ "questionId": "q-...", "selected": ["Disk"], "typed": "" }]
}
```

`selected` holds option labels exactly as sent, and `typed` holds the person's own words, at most 4 KiB. A single-choice question takes one label or typed words. A `multiSelect` question takes several labels, typed words, or both. A question left out, or left blank, stays unanswered, and at least one must be answered. `answeredOn` names your display, and the record keeps it as `source_answered_on`.

pi-decisions replies on `decision-form-answer-result` with `{ "schema": "decision-form-answer-result.v1", "formId", "ok", "reason"? }`. After `ok: true`, the question ends as if the person had answered in the panel: the agent gets the answer, the record is filed, and a package that asked gets `decision-answer`. The first answer wins, so one that comes later is refused with `the question is no longer open`. Any other refusal leaves the question open.

Send only what the person chose or typed on your display. Never let an agent, a model or a default fill in an answer.

## Older decisions

An option can name the older decisions that picking it would change:

```json
{
  "label": "Memory",
  "changes": [
    { "decision": "dec-abcdefabcdef", "date": "2026-11-24", "about": "keep the cache on disk", "extent": "whole" },
    { "decision": "dec-fedcbafedcba", "date": "2025-12-03", "about": "clear the cache every night", "extent": "part", "noLongerValid": "the time of 2 AM" }
  ]
}
```

| Field | Value |
|---|---|
| `decision` | The older decision's id, without spaces, at most 200 characters |
| `date` | Its day, as `YYYY-MM-DD` |
| `about` | What it decided, at most 200 characters. Write it for someone who has forgotten the decision. |
| `extent` | `whole` when nothing of it stays valid, otherwise `part` |
| `noLongerValid` | Required for `part`: what in it is no longer valid, at most 300 characters. Refused for `whole`. |

The panel shows a line for each one under the option, without the id. Another display gets these lines at the end of the option's `description`. When the person picks the option, [the record](reference.md#links-to-older-decisions) names the older decisions. Another option or typed words save none of them.

## When a message waits for a busy turn

When pi-decisions queues a custom message to an active turn with `pi.sendMessage` and `deliverAs: "steer"`, it then emits `session-message-waiting` on `pi.events`:

```json
{ "schema": "session-message-waiting.v1", "sessionId": "..." }
```

`sessionId` is the current session's id from `ctx.sessionManager.getSessionId()`. Another package in the same Pi process can listen for this event and yield foreground work so the active turn reads the queued message.

pi-decisions does not emit this event for idle wakes, quiet appends after a stopped turn, `nextTurn` notices, messages held during compaction, or failed sends. It catches listener errors without retrying the send.

`wait-what` is an optional skill that a person may have installed. pi-decisions does not include it. When Explain uses it, pi-decisions sends the request through `pi.sendUserMessage`. Pi emits its own `input` event for that request instead.
