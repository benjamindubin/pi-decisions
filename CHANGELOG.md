# Changelog

## [Unreleased]

### Removed

- The optional decision model is gone from Pi and Claude Code. The messages you type are no longer judged, so a decision is saved only when you answer a question, use `/answer` or `/decide`, or run `pi-decisions file-transcript`.
- `/decisions remove N` is gone. It moved only records that the decision model filed.
- The settings `classifier`, `decisionCutoff` and `classifierTimeoutMs`, the `PI_DECISIONS_CLASSIFIER_TOKEN` variable and `classifierToken` in `secrets.json` have no effect. You can delete them, and `secrets.json` with them.

An older settings file still loads, and its other settings apply. While it names a `classifier`, Pi and Claude Code tell you once per session that nothing is judged, and `script/setup --check` says so too. Delete `classifier` from the file to stop the notice. pi-decisions does not change the file itself.

Records the decision model filed stay where they are and can be read as before. `/decisions` still lists them in their session, and one that was never saved is still filed when its Pi session starts or with `/decisions retry`.

### Changed

- A `quitWaitMs` setting that cannot be used is reported on its own, and the default applies.
- Keep `decision_ask` visible to the model when a tool finder hides callable tools.
- Tell the agent to pass the project name when a question belongs to a project it is working on.
- Pass the original Pi session ID to script backends, including on retries. Leave it unset when there is no known Pi session.

## [1.0.0] - 2026-12-30

This is the first public release of pi-decisions. See the [README](README.md) for what it does and how to use it.
