import { Art, type Tone } from "./Art";
import { IconButton } from "./Button";

export interface CardProps {
  title: string;
  subtitle?: string;
  tone: Tone;
  /** An image in the asset manifest to show in place of the flat tone. */
  asset?: string;
  /** Where the card leads. */
  href: string;
  /** When given, the card shows a round play control over its art. */
  onPlay?: () => void;
  /** True while this card's content is the thing playing: the control becomes pause. */
  playing?: boolean;
}

/** A tile for a station or playlist: art, a title and one line of supporting text. */
export function Card({ title, subtitle, tone, asset, href, onPlay, playing = false }: CardProps) {
  return (
    <article className="sr-card" data-playing={playing || undefined}>
      <a className="sr-card-link" href={href}>
        <Art tone={tone} asset={asset} />
        <span className="sr-card-title">{title}</span>
        {subtitle ? <span className="sr-card-subtitle">{subtitle}</span> : null}
      </a>
      {onPlay ? (
        <span className="sr-card-action">
          <IconButton icon={playing ? "pause" : "play"} label={`${playing ? "Pause" : "Play"} ${title}`} variant="primary" onClick={onPlay} />
        </span>
      ) : null}
    </article>
  );
}
