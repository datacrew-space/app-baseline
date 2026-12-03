---
name: start-app
description: Start an app from one sentence, scaffolded off app-baseline, then grill the idea, write the spec and the tickets. Use only when the owner names app-baseline ("build X scaffolded off of app-baseline", "start a new app from app-baseline", "adopt app-baseline in this repo") or the folder already holds the app-baseline scaffold and the owner wants to continue it. Not for a generic project kickoff that does not name app-baseline.
---

# Start an app

The owner's sentence is the whole brief. The first thing they see after it is the first grilling question, not
setup questions. Every step ends with a check you can run. Resume at the first step whose check fails
(`scripts/start_app_status.py FOLDER` prints it as `next:`).

## Rules

- Upstream skills are used as installed, never copied or edited (MIT, by Matt Pocock, `mattpocock/skills`).
  `grill-with-docs`, `to-spec`, `to-tickets` and `setup-matt-pocock-skills` set `disable-model-invocation`, so the
  Skill tool cannot start them: read the installed `SKILL.md` and follow it. `grilling` and `domain-modeling` can be
  called with the Skill tool.
- Find the plugin by name, newest installed version, from `plugin-path` in the status output. Hardcode no path.
- Ask nothing the [patterns](../../docs/patterns/README.md) answer (stack, auth, logging, folders, skills,
  idea to delivery). Depart from one only when the owner asks, and record it as an ADR.
- Never overwrite a file. Existing repositories get only the missing parts.
- The owner alone creates the GitHub repository, enters secrets and makes anything public. The owner's explicit
  "build X scaffolded off of app-baseline" counts as yes to creating the triage labels in that new repository; in an
  existing repository, ask first.
- Name no client, product, person or host in what you write.
- The `ci-workflows` links below are pinned on their own; the conformance check does not cover
  them, so move both together when you update the CI callers' pin.

## Steps

| # | Step | Done when |
|---|------|-----------|
| 1 | **Check state.** In the target folder (create it if new) run `uv run python scripts/start_app_status.py FOLDER` from an app-baseline checkout | It prints `plugin: mattpocock-skills <version>`. Exit 3 means the plugin is missing: print its install instructions and stop |
| 2 | **Scaffold, locally.** `git init` if there is no `.git`. Then `uv run python scripts/fill_scaffold.py FOLDER --node` (add `--python` only if the idea needs Python). It adds only missing files | Output lists `added` and `kept` lines; status says `scaffold: present` |
| 3 | **Ticket guides.** Follow [set-up-tickets](https://github.com/datacrew-space/ci-workflows/blob/16433b3f96e35832461eaeccba3957cd1236743a/skills/set-up-tickets/SKILL.md) from a checkout of `ci-workflows` at that commit: run only its `scripts/add-ticket-docs.sh FOLDER` now. Edit only files it marked `added`, and only where the repository differs. Skip its label steps for now | Status says `guides: present`; a second run prints only `kept` |
| 4 | **Read** [the patterns](../../docs/patterns/README.md) and the folder's `AGENTS.md` | You can say which settings they already answer |
| 5 | **Grill.** Read the installed `skills/engineering/grill-with-docs/SKILL.md` under `plugin-path` and follow it, starting from the owner's sentence. Your next message is the first question, with your recommended answer | The owner answered the questions and the glossary and ADRs it wrote are in the folder |
| 6 | **Spec.** Read and follow the installed `to-spec`. It needs a tracker: if the repository does not exist yet, say so, ask the owner to create it (their step), and wait | The spec is on the tracker; run status again with `--spec-done` |
| 7 | **Labels.** `bash scripts/ensure-triage-labels.sh OWNER/REPO` from the same pinned `ci-workflows` checkout, once the repository exists, under the label rule above | `gh label list --repo OWNER/REPO` shows the five triage labels |
| 8 | **Tickets.** Read and follow the installed `to-tickets`. The owner approves the list | The tickets are on the tracker with blocking links; status with `--tickets-done` says `next: ci-flows` |
| 9 | **CI.** Follow [set-up-ci-flows](https://github.com/datacrew-space/ci-workflows/blob/16433b3f96e35832461eaeccba3957cd1236743a/skills/set-up-ci-flows/SKILL.md) for the pinned callers, variables and secrets | Each of its steps is done or listed for the owner |
| 10 | **Report.** List what is done and what only the owner can do: create the repository, enter the secrets and variables, make it public | The owner has the list |

## If a step fails

- No plugin: step 1 stops; nothing else runs.
- `gh` missing or not signed in: steps 7 and later wait; the local steps stand.
- The folder already has files: step 2 keeps them and reports how many.
