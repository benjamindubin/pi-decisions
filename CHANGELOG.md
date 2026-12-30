# Changelog

## [Unreleased]

- Keep `decision_ask` visible to the model when a tool finder hides callable tools.
- Tell the agent to pass the project name when a question belongs to a project it is working on.
- Pass the original Pi session ID to script backends, including on retries. Leave it unset when there is no known Pi session.

## [1.0.0] - 2026-12-30

This is the first public release of pi-decisions. See the [README](README.md) for what it does and how to use it.
