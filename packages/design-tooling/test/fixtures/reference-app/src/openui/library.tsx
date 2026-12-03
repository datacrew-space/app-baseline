// The OpenUI library: what a model may compose a screen from.
//
// Each entry renders reference-app library components (through the same connected wrappers the
// hand-assembled pages use) and takes only content: text, and station or track ids from the bundled
// catalogue. No entry takes a colour, size, class or style, so generated output cannot bring its
// own look, and every station or track it shows is one the app can really play.
//
// The app's chrome (Navigation, SearchField, PlayerBar, NowPlayingView) is not in this library:
// a model composes the content of a screen, and the hand-assembled shell stays around it.
//
// OpenUI Lang arguments are positional and follow each schema's key order, so required props
// come first.
import { createLibrary, defineComponent, type PromptOptions } from "@openuidev/react-lang";
import { z } from "zod/v4";
import { StationCards, StationHeader, TrackRows } from "../app/connected";
import { Notice, PageHeader, Section as LibrarySection, Stack } from "../components";
import { STATION_IDS, TRACK_IDS, stations, tracks } from "../data/catalog";

const stationId = z.enum(STATION_IDS as [string, ...string[]]);
const trackId = z.enum(TRACK_IDS as [string, ...string[]]);

export const StationGrid = defineComponent({
  name: "StationGrid",
  description: "A grid of station cards. Each card shows the station's art, name and description, links to it, and can start it playing.",
  props: z.object({ stations: z.array(stationId).min(1).max(12).describe("Station ids, in the order to show them") }),
  component: ({ props }) => <StationCards stationIds={props.stations} label="Stations" />,
});

export const TrackList = defineComponent({
  name: "TrackList",
  description: "A list of tracks. Each row shows the title, artist and length, and plays the track when chosen.",
  props: z.object({ tracks: z.array(trackId).min(1).max(12).describe("Track ids, in the order to show them") }),
  component: ({ props }) => <TrackRows trackIds={props.tracks} label="Tracks" />,
});

export const Note = defineComponent({
  name: "Note",
  description: "A short boxed note in plain words, e.g. to explain why a section is there.",
  props: z.object({
    title: z.string().describe("3 to 8 words"),
    body: z.string().describe("One or two sentences"),
  }),
  component: ({ props }) => <Notice title={props.title}>{props.body}</Notice>,
});

export const Feature = defineComponent({
  name: "Feature",
  description: "One station shown large with its art, description and a play button. Use at most one, first.",
  props: z.object({
    station: stationId,
    eyebrow: z.string().describe("Small label above the station name, e.g. 'Start here'"),
  }),
  component: ({ props }) => <StationHeader stationId={props.station} eyebrow={props.eyebrow} heading="section" />,
});

export const Section = defineComponent({
  name: "Section",
  description: "A titled block holding one grid, one list or one note.",
  props: z.object({
    title: z.string().describe("Section heading, 1 to 4 words"),
    body: z.union([StationGrid.ref, TrackList.ref, Note.ref]),
    eyebrow: z.string().optional().describe("Small label above the heading"),
  }),
  component: ({ props, renderNode }) => (
    <LibrarySection title={props.title} eyebrow={props.eyebrow}>
      {renderNode(props.body)}
    </LibrarySection>
  ),
});

export const Screen = defineComponent({
  name: "Screen",
  description: "A whole screen: a heading, then blocks from top to bottom.",
  props: z.object({
    title: z.string().describe("Screen heading, 2 to 6 words"),
    blocks: z.array(z.union([Feature.ref, Section.ref])).min(1).max(6),
    eyebrow: z.string().optional().describe("Small label above the heading"),
    lead: z.string().optional().describe("One sentence under the heading"),
  }),
  component: ({ props, renderNode }) => (
    <Stack>
      <PageHeader title={props.title} eyebrow={props.eyebrow} lead={props.lead} />
      {renderNode(props.blocks)}
    </Stack>
  ),
});

export const ROOT = "Screen";

export const library = createLibrary({
  root: ROOT,
  components: [Screen, Feature, Section, StationGrid, TrackList, Note],
});

const catalogueLines = [
  "Stations (id: name, description):",
  ...stations.map((station) => `- ${station.id}: ${station.name}, ${station.seed}`),
  "Tracks (id: title, artist):",
  ...tracks.map((track) => `- ${track.id}: ${track.title}, ${track.artist}`),
];

/** Options for `library.prompt()`. test/prompt.test.ts keeps system-prompt.txt equal to its output. */
export const promptOptions: PromptOptions = {
  toolCalls: false,
  bindings: false,
  builtinFunctions: false,
  preamble: "You compose one screen for Reference App, a small music app, in OpenUI Lang. You choose structure and wording. You cannot choose colours, type or spacing: the components carry the design system.",
  additionalRules: [
    "Use only the components listed. There is no way to add a colour, size, class, style, image or link.",
    "Use only station and track ids from the catalogue below. Never invent an id.",
    "Write no state, no queries, no actions and no built-in functions: a screen is `root = Screen(...)` plus the definitions it refers to.",
    "Keep wording plain and short. Do not name real artists, brands or services that are not in the catalogue.",
    ...catalogueLines,
  ],
  examples: [
    [
      'root = Screen("An easy afternoon", [feature, more], "For you", "A station to start with and a few tracks to follow.")',
      'feature = Feature("window-seat", "Start here")',
      'more = Section("Then try", TrackList(["thoughtness", "free-to-use-8"]))',
    ].join("\n"),
  ],
};
