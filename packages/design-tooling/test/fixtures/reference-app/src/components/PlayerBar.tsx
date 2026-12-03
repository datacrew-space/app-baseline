import type { ReactNode } from "react";
import { Art, type Tone } from "./Art";
import { IconButton } from "./Button";
import { Slider } from "./Slider";
import { formatTime } from "./time";

export interface NowPlayingTrack {
  title: string;
  artist: string;
  tone: Tone;
  /** The station or playlist the track is playing from. */
  station?: string;
}

/** What a player surface shows and the controls it offers. Both the bar and the now-playing view take it. */
export interface TransportProps {
  /** Nothing is loaded when this is absent: the surface shows its idle state and disables its controls. */
  track?: NowPlayingTrack;
  playing: boolean;
  /** Seconds. */
  position: number;
  /** Seconds. */
  duration: number;
  /** 0 to 1. */
  volume: number;
  feedback?: "up" | "down";
  /** A playback problem to show in place of the artist line. */
  error?: string;
  onToggle: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (seconds: number) => void;
  onVolume: (volume: number) => void;
  onThumbUp: () => void;
  onThumbDown: () => void;
}

export function Seek({ position, duration, onSeek, disabled }: Pick<TransportProps, "position" | "duration" | "onSeek"> & { disabled: boolean }) {
  return (
    <div className="sr-seek">
      <span className="sr-time">{formatTime(position)}</span>
      <Slider
        label="Seek"
        value={position}
        max={duration}
        step={0.1}
        valueText={`${formatTime(position)} of ${formatTime(duration)}`}
        onChange={onSeek}
        disabled={disabled}
      />
      <span className="sr-time">{formatTime(duration)}</span>
    </div>
  );
}

export function TransportControls(props: TransportProps & { size: "regular" | "large" }) {
  const idle = !props.track;
  return (
    <div className="sr-transport" data-size={props.size}>
      <IconButton icon="thumb-down" label="Thumbs down" onClick={props.onThumbDown} pressed={props.feedback === "down"} disabled={idle} />
      <IconButton icon="previous" label="Previous" onClick={props.onPrevious} disabled={idle} />
      <IconButton icon={props.playing ? "pause" : "play"} label={props.playing ? "Pause" : "Play"} variant="primary" size={props.size} onClick={props.onToggle} disabled={idle} />
      <IconButton icon="next" label="Next" onClick={props.onNext} disabled={idle} />
      <IconButton icon="thumb-up" label="Thumbs up" onClick={props.onThumbUp} pressed={props.feedback === "up"} disabled={idle} />
    </div>
  );
}

export function songLine(track: NowPlayingTrack): ReactNode {
  return track.station ? `${track.artist} · ${track.station}` : track.artist;
}

export interface PlayerBarProps extends TransportProps {
  /** Where the song title leads: the now-playing view. */
  nowPlayingHref: string;
  /** Shown when nothing is loaded. */
  idleText: string;
}

/** The bar pinned to the bottom of the app: the current song, transport, seek and volume. */
export function PlayerBar(props: PlayerBarProps) {
  const { track } = props;
  return (
    <footer className="sr-player" aria-label="Player">
      <div className="sr-player-song">
        {track ? (
          <>
            <Art tone={track.tone} size="thumb" />
            <div className="sr-player-text">
              <a className="sr-player-title" href={props.nowPlayingHref}>
                {track.title}
              </a>
              {props.error ? (
                <p className="sr-player-error" role="alert">
                  {props.error}
                </p>
              ) : (
                <p className="sr-player-artist">{songLine(track)}</p>
              )}
            </div>
          </>
        ) : (
          <p className="sr-player-artist">{props.idleText}</p>
        )}
      </div>
      <TransportControls {...props} size="regular" />
      <Seek position={props.position} duration={props.duration} onSeek={props.onSeek} disabled={!track} />
      <div className="sr-player-volume">
        <Slider label="Volume" value={props.volume} max={1} step={0.01} valueText={`${Math.round(props.volume * 100)} percent`} onChange={props.onVolume} />
      </div>
    </footer>
  );
}
