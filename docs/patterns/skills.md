# Skills

## Default

- Preferred skills: `mattpocock-skills` for engineering workflow (grilling, specs, tickets, triage) and
  `impeccable` for front-end design.
- Use upstream skills as installed. Never copy or edit them in an app.
- App-specific agent guidance goes in the app's `AGENTS.md`, and per-repo skill settings in `docs/agents/`.

## Why

Upstream skills keep improving. A copy goes stale, and an edit cannot be updated.

## How to use it

- Layout: this repository's `skills/` and `rules/` hold only what is specific to building apps this way. `skills/start-app/SKILL.md`
  starts an app from one sentence and links the skills it uses; the plugin loads it from `skills/`. `skills/read-an-app/SKILL.md` teaches an agent to learn a running app from its
  own `/llms.txt`, `/openapi.json` and `/docs`, so no per-app skill is copied into a host repo.
- `mattpocock-skills`: `setup-matt-pocock-skills` writes the issue tracker, triage labels and domain-doc layout
  once per repo. `grill-with-docs`, `to-spec`, `to-tickets`, `triage` and the setup skill are
  user-invoked only (`disable-model-invocation: true` in each `SKILL.md`), so an agent reads the installed
  `SKILL.md` and follows it instead of calling the Skill tool.
- `impeccable`: its `SKILL.md` covers designing, critiquing and polishing a front end. It reads `PRODUCT.md`
  and `DESIGN.md` from the project, so a front-end app keeps both.
- For this repository's own look, tokens and the lint stay the rule (see
  [folder-structure.md](folder-structure.md)); use `impeccable` to propose changes to `tokens.json`, not to
  add styles to the pages package.

## When to depart

Another skill set, or a forked skill, needs an ADR in the app's repo.

## Gaps

- A new session finds `start-app` only once the plugin is discoverable (#10).
- Whether `impeccable` agrees with the scaffold's no-class rule on `packages/pages` has not been tested.
