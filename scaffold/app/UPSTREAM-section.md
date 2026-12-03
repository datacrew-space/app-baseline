<!-- Template: an app repo pastes this section into its AGENTS.md and writes its own `.agents/upstream.yaml` listing app-baseline as upstream. -->

## Upstream

This repo builds on `datacrew-space/ci-workflows` and `agent-baseline`. Downstream: `crew-blog` builds on this repo, and `homestead` builds on crew-blog. The chain is declared in `.agents/upstream.yaml`.

Before you add a primitive (a store, queue, player, auth path, CI job) or define a term, search upstream: read `.agents/upstream.yaml`, then the files it lists in each upstream repo (the `find-upstream` skill walks the chain). Use an upstream term as written; do not redefine it. If upstream already has the primitive, reuse it. If it lacks something every downstream will need, propose it upstream rather than building a local copy. A ticket or PR that adds a primitive says `Upstream checked:` and names what it searched and found.
