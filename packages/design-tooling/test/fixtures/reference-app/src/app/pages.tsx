// The hand-assembled pages. Each is built from library components only.
import { artOrigins } from "../components/art-assets";
import { Button, List, ListRow, Notice, NowPlayingView, PageHeader, Prose, SearchField, Section } from "../components";
import { STATION_IDS, TRACK_IDS, searchCatalog, stationById, stations, tracks } from "../data/catalog";
import { usePlayer } from "../player/PlayerProvider";
import { StationCards, StationHeader, TrackRows, useTransport } from "./connected";
import { href, navigate, replaceRoute } from "./router";

export function HomePage() {
  return (
    <>
      <PageHeader eyebrow="Reference App" title="Something gentle to listen to" lead="Five small stations built from six openly licensed recordings." />
      <Section title="Stations">
        <StationCards stationIds={STATION_IDS} label="Stations" />
      </Section>
      <Section title="Every track">
        <TrackRows trackIds={TRACK_IDS} label="Every track" />
      </Section>
    </>
  );
}

export function StationPage({ id }: { id: string }) {
  if (!STATION_IDS.includes(id)) return <NotFoundPage what={`There is no station called “${id}”.`} />;
  const station = stationById(id);
  return (
    <>
      <StationHeader stationId={id} eyebrow="Station" />
      <Section title="In this station">
        <TrackRows trackIds={station.trackIds} stationId={id} label={`Tracks in ${station.name}`} />
      </Section>
    </>
  );
}

export function SearchPage({ query }: { query: string }) {
  const found = searchCatalog(query);
  const nothing = found.stations.length === 0 && found.tracks.length === 0;
  return (
    <>
      <PageHeader title="Search" />
      <SearchField label="Search stations, tracks and artists" placeholder="Stations, tracks, artists" value={query} onChange={(value) => replaceRoute(href.search(value))} />
      {query.trim() === "" ? (
        <Notice title="Find something to play">Try a station name such as “Music Box”, or an artist such as “Komiku”.</Notice>
      ) : nothing ? (
        <Notice title={`Nothing matches “${query.trim()}”`}>There are {stations.length} stations and {tracks.length} tracks here. Check the spelling, or browse them all from Home.</Notice>
      ) : null}
      {found.stations.length > 0 ? (
        <Section title="Stations">
          <StationCards stationIds={found.stations.map((station) => station.id)} label="Matching stations" />
        </Section>
      ) : null}
      {found.tracks.length > 0 ? (
        <Section title="Tracks">
          <TrackRows trackIds={found.tracks.map((track) => track.id)} label="Matching tracks" />
        </Section>
      ) : null}
    </>
  );
}

export function NowPlayingPage() {
  const transport = useTransport();
  const { player, state } = usePlayer();
  const station = state.stationId ? stationById(state.stationId) : undefined;
  const first = stations[0];
  return (
    <NowPlayingView
      {...transport}
      idle={
        <Notice title="Nothing is playing">
          <Button variant="primary" icon="play" onClick={() => player.playStation(first.id)}>
            Play {first.name}
          </Button>
        </Notice>
      }
    >
      {station ? (
        <Section title={station.name} eyebrow="Playing from">
          <TrackRows trackIds={station.trackIds} stationId={station.id} label={`Tracks in ${station.name}`} />
        </Section>
      ) : null}
    </NowPlayingView>
  );
}

export function CreditsPage() {
  return (
    <>
      <PageHeader title="Credits" lead="Everything you can hear or read here is openly licensed. Nothing comes from a reference site." />
      <Section title="Recordings">
        <List label="Recordings and their licences">
          {tracks.map((track) => (
            <ListRow key={track.id} title={track.credit} subtitle={`${track.licence} · Wikimedia Commons`} meta="Source" href={track.source} />
          ))}
        </List>
      </Section>
      <Section title="Images">
        <List label="Images and where they came from">
          {artOrigins().map((origin) => (
            <ListRow
              key={origin.id}
              title={origin.id}
              subtitle={`${origin.placeholder ? "Placeholder · " : ""}${origin.service} · ${origin.checkpoint} · ${origin.date.slice(0, 10)}`}
              meta={origin.placeholder ? "Placeholder" : "Generated"}
            />
          ))}
        </List>
      </Section>
      <Section title="Typefaces">
        <Prose>Cormorant Garamond and Nunito Sans, both under the SIL Open Font License 1.1, bundled from the Fontsource packages.</Prose>
      </Section>
    </>
  );
}

export function NotFoundPage({ what = "That address does not lead anywhere." }: { what?: string }) {
  return (
    <Notice title="Not found">
      {what}
      <Button onClick={() => navigate(href.home)}>Back to Home</Button>
    </Notice>
  );
}
