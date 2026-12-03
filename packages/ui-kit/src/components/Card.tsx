"use client";

import type { ReactNode } from "react";
import { useLink } from "./Link.js";

export interface CardProps {
  title: string;
  subtitle?: string;
  /** Where the card leads. */
  href: string;
  /** A picture shown above the title, inside the link: an image, an `IconShape`, anything that fills a square. */
  media?: ReactNode;
  /** A control laid over the media's corner, outside the link: usually an `IconButton`. */
  action?: ReactNode;
}

/** A tile: optional media, a title and one line of supporting text. */
export function Card({ title, subtitle, href, media, action }: CardProps) {
  const Link = useLink();
  return (
    <article className="kit-card">
      <Link className="kit-card-link" href={href}>
        {media ? <span className="kit-card-media">{media}</span> : null}
        <span className="kit-card-title">{title}</span>
        {subtitle ? <span className="kit-card-subtitle">{subtitle}</span> : null}
      </Link>
      {action ? <span className="kit-card-action">{action}</span> : null}
    </article>
  );
}
