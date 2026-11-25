// Shows a screen written in OpenUI Lang, if the gate accepts it.
//
// The app itself calls no model. Two samples were written by hand to system-prompt.txt. The third,
// live-screen.openui, is one model's reply to that prompt, recorded unedited by scripts/generate.mjs
// with its origin in live-screen.json. All three take the same path: validateScreen first, Renderer
// only when it passes.
import { Renderer } from "@openuidev/react-lang";
import { Notice, Prose, Section, Stack } from "../components";
import { validateScreen } from "./gate";
import { library, ROOT } from "./library";
import origin from "./live-screen.json";
import live from "./live-screen.openui?raw";
import recorded from "./recorded-screen.openui?raw";
import rejected from "./rejected-screen.openui?raw";

const BY_HAND = "This sample was written by hand to the library’s system prompt; no model was called.";
const SAMPLES: Record<string, { source: string; origin: string }> = {
  "": { source: recorded, origin: BY_HAND },
  rejected: { source: rejected, origin: BY_HAND },
  live: {
    source: live,
    origin: `This is one model’s reply, shown exactly as received: ${origin.servedModel} through ${origin.provider} on ${origin.generated}, given the library’s system prompt and the brief “${origin.brief}”`,
  },
};
const LINKS = [
  { sample: "", label: "the hand-written sample" },
  { sample: "live", label: "a recorded model reply" },
  { sample: "rejected", label: "a sample the gate refuses" },
];

export function GeneratedScreen({ source }: { source: string }) {
  const verdict = validateScreen(source, library, ROOT);
  if (!verdict.ok) {
    return (
      <Notice title="This screen was not shown" tone="problem">
        <Prose>It asks for things the Reference App library does not allow.</Prose>
        {verdict.problems.map((problem) => (
          <Prose key={problem}>{problem}</Prose>
        ))}
      </Notice>
    );
  }
  // Renderer wraps its output in two elements of its own with inline styles (position, and an
  // opacity fade used while a Query loads). They carry no colour, type or size; test/openui.test.tsx
  // pins exactly what they are.
  return <Renderer response={verdict.source} library={library} isStreaming={false} />;
}

export function GeneratedPage({ sample }: { sample: string }) {
  const chosen = SAMPLES[sample];
  if (chosen === undefined) return <Notice title="Not found">There is no sample called “{sample}”.</Notice>;
  return (
    <Stack>
      <GeneratedScreen source={chosen.source} />
      <Section title="Where this came from" eyebrow="OpenUI">
        <Prose>The screen above is OpenUI Lang, checked against the Reference App library and then rendered with it. {chosen.origin}</Prose>
        <Prose>
          See also{" "}
          {LINKS.filter((link) => link.sample !== sample).map((link, index) => (
            <span key={link.sample}>
              {index > 0 ? " and " : ""}
              <a href={link.sample ? `#/generated/${link.sample}` : "#/generated"}>{link.label}</a>
            </span>
          ))}
          .
        </Prose>
      </Section>
    </Stack>
  );
}
