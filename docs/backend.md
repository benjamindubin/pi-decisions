# Saving records with a script

When setup's answer is a script, pi-decisions runs it for each record, with the record as JSON on standard input. It can run more than once for the same record: after a failed attempt, at `/decisions retry`, and when Pi starts again with the record not yet saved.

| Field | Value |
|---|---|
| `schema` | `"pi-decisions.filing.v1"` |
| `op` | `"write"` for a new record, `"interpret"` when an agent's interpretation is added to a record already saved |
| `id` | the decision's id, `dec-` and 12 hexadecimal digits |
| `fileName` | a suggested file name: the `date` of the record (or `undated`), a short slug of the question and the id, then `.md`. It holds only lower-case letters, digits and hyphens before `.md`, so it never names a folder. |
| `markdown` | the record, exactly as it should be saved |
| `bytes` | the size of `markdown` in bytes, as UTF-8 |
| `sha256` | the SHA-256 of `markdown` |
| `front` | the record's front matter as an object, for choosing where to save it |

The script saves `markdown` byte for byte, reads it back, and prints one line of JSON as the last line of its output:

```json
{"schema":"pi-decisions.receipt.v1","id":"dec-abcdefabcdef","location":"/where/it/went.md","bytes":812,"sha256":"..."}
```

It exits 0 when the record is saved, and any other code when it is not.

- `bytes` and `sha256` describe what the script read back after writing, not what it received. pi-decisions compares them with what it sent. A missing receipt, an empty record, or a size or SHA-256 that differs is reported as not filed.
- The receipt can have one more field, `notice`: a text about the saved record, such as "It has no project yet". pi-decisions passes it to the agent at once, and wakes an agent that is idle. The message first says that the record is filed and that the agent need not file it. In Claude Code, you see it in the reply to your command, and the agent reads it on its next turn. `pi-decisions file-transcript` prints it in the receipt. The record counts as filed.
- Saving the same `id` with the same bytes again must change nothing and return the same receipt, because pi-decisions files an unfiled answer again when Pi restarts.
- For `"interpret"`, the script replaces the saved record. The new record is the old one, byte for byte up to its final line breaks, then a blank line and the interpretation section. Only the line breaks at the very end of the old record are replaced.
- A script that runs longer than its time limit is stopped, and that attempt counts as failed. [Settings](settings.md) gives the limit and how to change it.

The script runs in the working folder of whatever runs it, and inherits that process's environment: the session's working folder and Pi's environment for an answer given in Pi, or the folder and environment of a `pi-decisions file-transcript` command, or Claude Code's working folder and the hook's environment for a record filed in Claude Code.

For a record from Pi, `PI_SESSION_ID` is the ID of the session where the decision was made, even on retry. A script can use it to find the session's project when the record names none. When the Pi session is unknown, pi-decisions leaves the variable unset, even if it was inherited. This includes `file-transcript` and Claude Code. The JSON request is unchanged.

In each case, `PATH` keeps only its absolute entries. A program named without a folder is looked up in those entries, so a file of the same name in the working folder is never run in its place. `PYTHONPATH` loses its empty entries, because Python reads each one as the current folder.

## File into projects with agent-projects

[agent-projects](https://github.com/benjamindubin/agent-projects) keeps each project in a folder of its own, with its decisions in `decisions/`. Its command `project-file-decision` is a script backend. Neither package needs the other.

1. Install agent-projects.
2. Run `script/setup --reconfigure` in the pi-decisions folder, choose the script, and give it the full path of `project-file-decision`. `command -v project-file-decision` prints it.
3. Run `/reload` in Pi.

A decision goes into the project its question names. When the question names none, agent-projects 1.1.0 or later takes the project the Pi session opened with `project open`. Otherwise it takes the project whose folder you work in, or the one you mapped that folder to. When it finds no such project, the decision waits in its inbox, and `project unassigned list` shows it. The settings of agent-projects say where the project folders are.
