# Patterns

The answers every app asks for, so nobody is asked twice. Each file gives the default, why, how to use it,
and when to depart. A claim about a package points at that package's own README or code; where the code does
not do something yet, the file says so under "Gaps".

| File | Question |
|---|---|
| [stack.md](stack.md) | Which front end, which Python? |
| [auth.md](auth.md) | Who is the user, and what may they do? |
| [logging.md](logging.md) | How does an app log, and how are secrets kept out? |
| [app-docs.md](app-docs.md) | How does an agent learn to use a running app? |
| [folder-structure.md](folder-structure.md) | Where does code go? |
| [standalone-and-embeddable.md](standalone-and-embeddable.md) | Does the app run alone, and can a host mount it? |
| [libraries.md](libraries.md) | Which helper libraries, and where are their skills? |
| [skills.md](skills.md) | Which agent skills, and where do they live? |
| [idea-to-delivery.md](idea-to-delivery.md) | How does an idea become merged code? |

## Departing from a default

Every default can be overridden for a reason. Write an ADR in the app's own repository (for example
`docs/adr/NNNN-<topic>.md`) that names the default, the choice, and why. One topic, one ADR. Do not edit a
file here to suit one app.

## Gaps today

- The scaffold has no sign-in and no logging yet; see [auth.md](auth.md) and [logging.md](logging.md).
- `crew-auth` and `crew-redact` are Python only. `crew-logger` has a TypeScript sibling with no redaction.
- None of the three is published to a package index.
