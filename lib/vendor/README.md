# Vendored code

`card-colors.mjs` is the shared card colors, version 1.2.0, copied unchanged from the theme package that publishes it for other packages. `card-colors.json` records its version and SHA-256, and `test/unit/card-colors.test.mjs` fails if the copy differs. The file's header refers to that package's own documentation and digest script, which are not part of this repository.

pi-decisions uses its `labelColor` for everything it draws in the package's color: the DECISION label, the selected option, the current question's tab and the answers on the review page (`packageColor` in `lib/card.mjs`). The answered cards it leaves in the conversation take their outline from `frameToken`, as every card does (`historyOutline` in `lib/card.mjs`). The open panel is pinned above the prompt and waits on the person, so its outline stays in the theme's `muted` color, as the shared file says for such boxes.

To take a new version, replace `card-colors.mjs` and `card-colors.json` together with the published ones. Never edit them here. `card-colors.d.mts` gives the file's types for this repository's type check.

`provider-marks.mjs` is the shared marks file, copied unchanged from the theme package that publishes it. `provider-marks.json` records its version and SHA-256, and `test/unit/provider-marks.test.mjs` fails if the copy differs. pi-decisions uses its company names for the "Written by" line of an interpretation. Replace both files together, never edit them here. `provider-marks.d.mts` gives the file's types.
