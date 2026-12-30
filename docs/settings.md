# Settings

`script/setup` asks where decision records are saved and writes the answer to the settings file. To change it, run `script/setup --reconfigure`. The other settings ship with their defaults. Change decision model settings in the file, then run `/reload` in Pi. Pi reads the panel setting again for each question. Claude Code reads the file again at each prompt.

## Where records go

| Choice | Records go to | `backend` in the settings file |
|---|---|---|
| 1 (the default) | A `decisions` folder inside the working folder | `{ "kind": "cwd" }` |
| 2 | One folder you name, for every project | `{ "kind": "folder", "path": "/absolute/path" }` |
| 3 | A script you name, which saves each record | `{ "kind": "script", "command": ["program", "argument"], "timeoutMs": 30000 }` |

Decision records are not meant for a repository. A records folder inside a git working tree gets a `.gitignore` holding `*` when it has none, whether it is the `decisions` folder or one you named, and whatever made it. The `decisions` folder also gets that file when pi-decisions creates it outside a working tree. pi-decisions never changes an ignore file that is already there.

After each save into a git working tree, pi-decisions asks git whether it ignores the record. When git does not, because an ignore file of yours lets the record through, pi-decisions warns you once per session, naming the folder. The record stays saved, and git can stage it until you change that ignore file.

An ignore file cannot stop git from tracking a record it already tracks, such as one committed before the folder had its `.gitignore`. After each save into a git working tree, pi-decisions also asks git which records in the folder it tracks. When there are any, the warning says so and suggests `git rm --cached`, which stops tracking them and keeps the files.

pi-decisions follows symbolic links to the records folder's real place, then looks for a `.git` folder or file above it before it runs git. A save outside a working tree never runs git. Without git installed, nothing is asked. Git runs with the folder's file system monitor, hooks and fetching turned off, and only from an absolute entry of your `PATH`, so a folder you opened cannot choose a program for it to start. A record saved through a script backend is the script's to keep out of git.

A decision record gets the permissions any new file gets in its folder under your umask, usually readable by others when the folder lets them in. The records folder is yours, so pi-decisions leaves its permissions alone. What pi-decisions keeps elsewhere that can hold your words is private to you: folders 0700 and files 0600 under `~/.local/state/pi-decisions`, or `$XDG_STATE_HOME/pi-decisions`. That covers Claude Code's hook state, with each prompt the decision model reads, and setup's install record.

[Saving records with a script](backend.md) describes what a script receives and what it prints. `timeoutMs` is optional: a number of milliseconds, more than 0. A script attempt that runs longer is stopped and counts as failed. Without it, the limit is 30 seconds. Any other value is reported when Pi starts, by Claude Code when it would file a record, and by `script/setup --check`.

## The panel

| Setting | What it does | Default |
|---|---|---|
| `maxQuestionLength` | The longest question the panel accepts, in Unicode code points, after spaces at either end are trimmed. A longer question is refused. Background detail belongs in `context`. | `500` |

A `maxQuestionLength` setting that is not a whole number of 1 or more uses the default of `500`. When the settings file can be read and its backend is valid, Pi warns at each session start if the setting is invalid, and `script/setup --check` reports it. Asking and filing still work.

If the setting becomes invalid during a session, the next question uses the default without a new warning. Once corrected, the new limit applies to the next question without a reload.

## Quitting Pi

| Setting | What it does | Default |
|---|---|---|
| `quitWaitMs` | How long quitting Pi waits for records still being saved, in milliseconds. A record not saved by then is saved when the session starts again. | `3000` |

A `quitWaitMs` setting that is not a number of 0 or more uses the default. Pi warns at each session start, and `script/setup --check` reports it.

## The decision model

A decision model can judge each message you type and file the ones it calls a decision. It is off until you name one.

| Setting | What it does | Default |
|---|---|---|
| `classifier` | The decision model: `null` for none, `{"model": "provider/id"}` for a decision model available in Pi, or `{"url": URL, "model": NAME}` for a System One endpoint, a server that answers the request shown in [the reference](reference.md#the-decision-model). A model in Pi works only in Pi. Claude Code needs an endpoint. | `null` |
| `decisionCutoff` | The probability of yes, from 0 to 1, at or above which a message is filed. | `0.5` |
| `classifierTimeoutMs` | The longest one judgment may take, in milliseconds. In Claude Code the wait for the message to appear in the transcript counts too. A judgment that takes longer files nothing and counts as the model not answering: one line, once per session, and no second try. | `30000` |

For example:

```json
{
  "backend": { "kind": "cwd" },
  "classifier": { "url": "http://127.0.0.1:8080/v1", "model": "example-model" },
  "decisionCutoff": 0.5
}
```

An endpoint that needs a token gets it from the `PI_DECISIONS_CLASSIFIER_TOKEN` environment variable, or else from `classifierToken` in `secrets.json` beside the settings file. Make that file readable only by you: `chmod 600 ~/.config/pi-decisions/secrets.json`, or the `secrets.json` beside your settings file when it is elsewhere.

The token goes in the `x-classifier-token` header, and only to that endpoint, since a redirect is refused. A token must be printable ASCII with no line break or other control character and no space at either end. pi-decisions refuses any other token before sending a request and judges nothing until it is fixed. The package never shows the token: an error from the request has it removed, whole and in any piece of six or more characters.

If `secrets.json` is there but cannot be read or is not valid JSON, no message is judged, and the reason names the file without quoting it. A missing file means no token.

A decision model setting that is not valid turns only the decision model off. Pi says why when it starts, Claude Code says why with the next message, and `/decide`, `/answer` and the panel still file. `script/setup --check` names the decision model and where its token comes from, and exits with an error when the token cannot be used.

## Claude Code

Interactive setup asks whether to add two hooks to Claude Code's user settings file, `~/.claude/settings.json`, or the one in `$CLAUDE_CONFIG_DIR`. The hooks make `/decide`, `/answer` and `/decisions` work in Claude Code, and let the decision model judge what you type there. The same approval adds a command file for each command to Claude Code's commands folder, so that its screen knows them ([reference](reference.md#claude-code)).

A command file that was there before is yours, whatever it holds. Setup leaves it as it is and never removes it. The command still works, because Claude Code knows it from your file.

Setup records which command files you approved. If a newer version adds files you have not approved, interactive setup asks about those files only. A no adds none and leaves the hooks. Without approval, setup names missing files and says that `script/setup --claude-code` adds them. `script/setup --check` reports them missing.

`--answers FILE` never prompts, even in a terminal. An omitted `claudeCode` grants no permission to add hooks or new command files. Previously approved hooks and command files can still be repaired or updated. Setting `claudeCode` to `true`, or passing `--claude-code`, approves adding the hooks and every command file.

The hooks name the Node program, this checkout and Claude Code's settings file. If you move the checkout, remove that Node version or change `$CLAUDE_CONFIG_DIR`, `script/setup --check` says the hooks are out of date and exits with an error. Run `script/setup` or `script/setup --claude-code` to repair them. Your own changes to the settings file stay.

A settings file that is a symbolic link stays a link: setup writes to the file it leads to. If that file cannot be read as settings, setup stops, names it and leaves it as it is.

- `script/setup --claude-code` adds the hooks and command files without asking.
- `script/setup --restore-claude-code` takes back only the hooks and the command files setup wrote.
- `script/setup --uninstall` takes them back too.
- `script/setup --forget-claude-code` drops setup's record of the hooks and the command files, as described below.

Before setup changes the file, it saves a record of the file's earlier bytes and of each hook it adds. That record alone tells a restore which hooks are setup's. The file keeps its permissions throughout.

When the file holds exactly what setup wrote, a restore writes back its earlier bytes. Otherwise a restore removes each hook setup added that is still exactly as setup wrote it, and leaves every other byte as you left it.

A hook of setup's that is no longer exactly as setup wrote it counts as deleted only when the restore can account for every hook in the file. A hook is accounted for when it is one of setup's, unchanged, or equals a hook its event held before setup's change.

Otherwise the restore names the event, shows each hook it cannot account for and says it may be setup's hook changed by hand. It leaves those hooks, keeps setup's record and exits with an error. Uninstall and every setup run that takes the hooks back do the same. Remove the hook by hand if it is setup's, then run the restore again.

The restore looks only at the hooks in this file. It cannot recognize setup's hook rewritten to equal a hook you had before, or moved out of the file's hooks.

When you have handled the file by hand and the restore still cannot finish, run `script/setup --forget-claude-code`. It drops setup's record of the hooks and of the command files, and changes nothing in the settings file or the commands folder. It lists each hook and each command file setup recorded, so you can remove any still there by hand. After that, a restore or an uninstall touches none of them.

In an answers file, `"claudeCode": true` or `false` answers the question.

## The settings file

The settings file is the first of these that applies:

1. `$PI_DECISIONS_CONFIG`, when that variable is set.
2. `$XDG_CONFIG_HOME/pi-decisions/config.json`, when `XDG_CONFIG_HOME` is an absolute path.
3. `~/.config/pi-decisions/config.json`.

Without a settings file, records go to the `decisions` folder in the working folder. A settings file that cannot be read, or whose backend cannot be used, is reported and nothing is saved anywhere else. In Pi, your answers stay in the session. They are saved when the session starts again after you corrected the file, or with `/decisions retry`.

A plain `script/setup` run goes on with such a file. It installs the package, prints a line that starts with `missing:` and names the fault, and says that no decision record can be saved until the settings file is fixed. `script/setup --check` reports the same and exits with an error.

`script/setup --answers FILE` and `script/setup --reconfigure` read the settings file before they change anything. When it cannot be read or does not hold a JSON object, they stop, name it and change nothing. A file that holds a JSON object but names a backend that cannot be used never stops setup. Your new answer replaces that backend.

Setup keeps its own record of what it installed, so that `script/setup --uninstall` removes exactly that, in `$XDG_STATE_HOME/pi-decisions/install.json`, or `~/.local/state/pi-decisions/install.json` when `XDG_STATE_HOME` is not an absolute path.

When the install record is there but cannot be read, does not hold a JSON object, or records its change to Claude Code's settings in another form, setup stops, names it and changes nothing. Every run needs the record except `--help`: an install with or without flags, `--check`, `--uninstall`, `--restore-claude-code` and `--forget-claude-code`.

A `config.json` that is a symbolic link stays a link when setup saves it: setup writes to the file it leads to, also when that file is not there yet. A file already there keeps its permissions. Uninstall removes the settings path, which for a link is the link alone.

## Answering setup from a file

`script/setup --answers FILE` reads setup's answer from a JSON file instead of the keyboard, for scripts and automated installs. The file must hold a JSON object, and `claudeCode`, when present, must be `true` or `false`. A relative file name or folder path starts from the folder you run setup in. So does a script given as a relative path with a slash, such as `./save.sh`. A plain name such as `python3` is still found through `PATH`, and the arguments stay as you gave them.

The file looks like this:

| Field | Value |
|---|---|
| `choice` | `"1"`, `"2"` or `"3"`, from the table above. |
| `path` | The folder, for choice 2. A leading `~/`, or `~` alone, means your home folder. |
| `command` | The script and its arguments, for choice 3: a list, or one string split at spaces. |
| `claudeCode` | `true` to add the Claude Code hooks and command files. `false` takes back the hooks and command files setup added, as `--restore-claude-code` does. Optional: omitting it never prompts or grants permission for new Claude Code changes. Previously approved files can still be updated. |

For example, `{"choice": "2", "path": "~/decisions"}`.

Run without a terminal and without `--answers`, setup asks nothing. It keeps a setting already saved, or else uses choice 1, leaves Claude Code alone apart from repairing hooks you approved before, and says so. Choosing again where records go keeps every other setting in the file.
