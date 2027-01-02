# Changelog

## [Unreleased]

- A question can show which older decision each option would change, such as "Replaces your decision of November 24, 2026: keep the cache on disk". When you pick that option, the new record names the older decision. Another option or your own words link nothing. With the new setting `linkCommand`, the agent links a decision in your own words afterwards and tells you in one line what it linked.
- The agent learns at once when your answer was saved but has no project yet. A script backend can say so in the new receipt field `notice`, and agent-projects does when a form named a vault or project that it does not know. Before, such an answer waited in an inbox, and nobody was told.
- The agent is told that what you asked for is already permission for exactly that, also when it is to happen later. It asks when something is unclear or has changed since. When you ask for a part only, such as the draft of an email, it does that part and asks whether to do the rest. Before, a session could ask again for a step that you had already requested.
- A decision is filed under the day it was for you. The `date` in the record and the date in its file name used to be the day in world time (UTC), so an answer given in the evening in America carried the date of the next day. `answered_at` still holds the exact time. Records that exist stay as they are.
- A tool of pi-decisions that you switch off before your first message stays off after `/reload` and when you resume the session. Before, it came back on.
- pi-decisions no longer reads the words of a message after `--` as options of Pi. Before, `pi -c -- --no-builtin-tools` could turn on a tool of pi-decisions that you had switched off.
- `script/setup --answers FILE` names the fields it does not know. When the file has no `choice`, it says that choice 1 applies.

## [2.0.1] - 2026-12-31

- Pi starts when another package already has a tool named `decision_ask`, `decision_close` or `decision_interpret`. Before, Pi stopped at its start with a message such as `Tool "decision_ask" conflicts`. pi-decisions now leaves out the tools whose names are taken, and the rest of it works. A notice names those tools and the package they come from.

## [2.0.0] - 2026-12-30

**After this update, quit Pi and start it again.** `/reload` is not enough: the question panel is missing until you restart. Open questions and answers stay in the session.

### Removed

- The optional decision model is gone from Pi and Claude Code. The messages you type are no longer judged, so a decision is saved only when you answer a question, use `/answer` or `/decide`, or run `pi-decisions file-transcript`.
- `/decisions remove N` is gone. It moved only records that the decision model filed.
- The settings `classifier`, `decisionCutoff` and `classifierTimeoutMs`, the `PI_DECISIONS_CLASSIFIER_TOKEN` variable and `classifierToken` in `secrets.json` have no effect. You can delete them, and `secrets.json` with them.

An older settings file still loads, and its other settings apply. While it names a `classifier`, Pi and Claude Code tell you once per session that nothing is judged, and `script/setup --check` says so too. Delete `classifier` from the file to stop the notice. pi-decisions does not change the file itself.

Records the decision model filed stay where they are and can be read as before. `/decisions` still lists them in their session, and one that was never saved is still filed when its Pi session starts or with `/decisions retry`.

### Changed

- A `quitWaitMs` setting that cannot be used is reported on its own, and the default applies.
- `decision_ask` stays visible to the agent when another package hides the tools it can call through a finder.
- The agent is told to name the project when a question belongs to a project it is working on.
- A script that saves records gets the ID of the Pi session that made the decision in `PI_SESSION_ID`, also on a retry. For any other decision the variable is unset.

## [1.0.0] - 2026-12-30

This is the first public release of pi-decisions. See the [README](README.md) for what it does and how to use it.
