// Library components wired to the catalogue and the player. Pages and the OpenUI library both
// use these, so a generated screen plays the same audio the hand-assembled pages do.
import { Art, Button, Card, Grid, IconButton, List, ListRow, PageHeader, formatTime, type TransportProps } from "../components";
import { stationById, trackById } from "../data/catalog";
import { usePlayer } from "../player/PlayerProvider";
import { href } from "./router";

/** Player state and actions in the shape PlayerBar and NowPlayingView take. */
export function useTransport(): TransportProps {
  const { player, state } = usePlayer();
  const track = state.trackId ? trackById(state.trackId) : undefined;
  return {
    track: track && {
      title: track.title,
      artist: track.artist,
      tone: track.tone,
      station: state.stationId ? stationById(state.stationId).name : undefined,
    },
    playing: state.playing,
    position: state.position,
    duration: state.duration,
    volume: state.volume,
    feedback: state.trackId ? state.feedback[state.trackId] : undefined,
    error: state.error,
    onToggle: () => player.toggle(),
    onNext: () => player.next(),
    onPrevious: () => player.previous(),
    onSeek: (seconds) => player.seek(seconds),
    onVolume: (volume) => player.setVolume(volume),
    onThumbUp: () => player.thumbUp(),
    onThumbDown: () => player.thumbDown(),
  };
}

/** Play a station, or pause/resume it when it is already the one loaded. */
function useStationToggle(stationId: string): { playing: boolean; toggle: () => void } {
  const { player, state } = usePlayer();
  const loaded = state.stationId === stationId;
  return { playing: loaded && state.playing, toggle: () => (loaded ? player.toggle() : player.startStation(stationId)) };
}

function StationCard({ stationId }: { stationId: string }) {
  const station = stationById(stationId);
  const { playing, toggle } = useStationToggle(stationId);
  return <Card title={station.name} subtitle={station.seed} tone={station.tone} asset={station.asset} href={href.station(station.id)} onPlay={toggle} playing={playing} />;
}

export function StationCards({ stationIds, label }: { stationIds: string[]; label: string }) {
  return (
    <Grid label={label}>
      {stationIds.map((id) => (
        <StationCard key={id} stationId={id} />
      ))}
    </Grid>
  );
}

/** A station's header: its art, name, description and a play control. */
export function StationHeader({ stationId, eyebrow, heading }: { stationId: string; eyebrow: string; heading?: "page" | "section" }) {
  const station = stationById(stationId);
  const { playing, toggle } = useStationToggle(stationId);
  return (
    <PageHeader
      heading={heading}
      eyebrow={eyebrow}
      title={station.name}
      lead={station.seed}
      art={<Art tone={station.tone} asset={station.asset} />}
      actions={
        <Button variant="primary" icon={playing ? "pause" : "play"} onClick={toggle}>
          {playing ? "Pause" : "Play station"}
        </Button>
      }
    />
  );
}

/** Tracks as rows. Choosing one plays it from `stationId` when given, else from the first station that has it. */
export function TrackRows({ trackIds, stationId, label }: { trackIds: string[]; stationId?: string; label: string }) {
  const { player, state } = usePlayer();
  return (
    <List label={label}>
      {trackIds.map((id) => {
        const track = trackById(id);
        const current = state.trackId === id && (stationId === undefined || state.stationId === stationId);
        const mark = state.feedback[id];
        return (
          <ListRow
            key={id}
            title={track.title}
            subtitle={mark === "down" ? `${track.artist} · skipped by thumbs down` : track.artist}
            meta={formatTime(track.durationSeconds)}
            leading={<Art tone={track.tone} size="thumb" />}
            trailing={mark === "up" ? <IconButton icon="thumb-up" label={`Liked: ${track.title}`} pressed disabled /> : undefined}
            current={current}
            onSelect={() => (stationId ? player.startStation(stationId, id) : player.playTrack(id))}
          />
        );
      })}
    </List>
  );
}
