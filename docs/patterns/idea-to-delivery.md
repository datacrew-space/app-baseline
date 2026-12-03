# Idea to delivery

## Default

1. Grill the idea with `grill-with-docs`. It records decisions as a glossary and ADRs as you go.
2. `to-spec` turns the conversation into a spec on the issue tracker.
3. `to-tickets` splits the spec into tracer-bullet tickets, with blocking links.
4. The owner approves the list. Each ticket that is fully specified gets the `ready-for-agent` label.
5. CI flows come from `ci-workflows`: follow its `set-up-ci-flows` skill.
6. An agent builds a ticket and opens a pull request. The reviewer reviews it; someone other than the author
   merges.

## Why

Questions get answered before code, each ticket is small enough to review, and the review does not depend on
who wrote the change.

## How to use it

- Skills: see [skills.md](skills.md). The setup skill `setup-matt-pocock-skills` creates the five triage
  labels (including `ready-for-agent`) and the `docs/agents/` files that `to-spec` and `to-tickets` expect.
- CI: `set-up-ci-flows` in `datacrew-space/ci-workflows` (`skills/set-up-ci-flows/SKILL.md`) marks each step
  as done by an agent or only by the owner. [../adopting-ci.md](../adopting-ci.md) covers the scaffold's callers.
- Reviewer: per that skill, the reviewer is on by default once its caller is merged, and the repository
  variable `CI_CODE_REVIEWER_ENABLED=false` turns it off. It needs its GitHub App and secrets first, which
  only the owner can create.
- Dispatcher: the scaffold carries `dispatch-ready-issues.yml`. As its own header says, it starts an agent on
  each open `ready-for-agent` issue whose blockers are closed, opens a draft PR, and stays off until the
  variable `ISSUE_DISPATCH_ENABLED` is `true`. It spends model money, so the owner decides. `ready-when-green.yml`
  is likewise off until `READY_WHEN_GREEN_ENABLED` is `true`. Nothing here says whether either is on by default
  for a new app; that is open in the parent spec.

## When to depart

A different planning or review flow needs an ADR in the app's repo.

## Gaps

- The "one sentence starts it" flow is [skills/start-app/SKILL.md](../../skills/start-app/SKILL.md). It has had no run
  in a fresh interactive session yet.
- This repository's own `AGENTS.md` says its review caller stays off until `CI_CODE_REVIEWER_ENABLED` is set,
  which differs from the `ci-workflows` skill's "on by default". Check the repo's caller and variable.
