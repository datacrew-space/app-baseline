import type { ReactNode } from "react";
import { Art } from "./Art";
import { Seek, songLine, TransportControls, type TransportProps } from "./PlayerBar";

export interface NowPlayingViewProps extends TransportProps {
  /** Shown in place of the song when nothing is loaded, e.g. a notice with a way to start. */
  idle: ReactNode;
  /** What comes after the controls, e.g. the rest of the station as a list. */
  children?: ReactNode;
}

/** The full-page player: large art, the song, seek, and large transport controls. */
export function NowPlayingView(props: NowPlayingViewProps) {
  const { track } = props;
  if (!track) return <div className="sr-now-playing">{props.idle}</div>;
  return (
    <div className="sr-now-playing">
      <Art tone={track.tone} size="hero" />
      <div className="sr-now-playing-text">
        <h1 className="sr-page-title">{track.title}</h1>
        <p className="sr-lead">{songLine(track)}</p>
        {props.error ? (
          <p className="sr-player-error" role="alert">
            {props.error}
          </p>
        ) : null}
      </div>
      <Seek position={props.position} duration={props.duration} onSeek={props.onSeek} disabled={false} />
      <TransportControls {...props} size="large" />
      {props.children}
    </div>
  );
}
