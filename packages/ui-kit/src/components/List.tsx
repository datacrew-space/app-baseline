"use client";

import { Children, isValidElement, type ReactNode } from "react";
import { useLink } from "./Link.js";

/** A bordered list of rows. Pass `ListRow`s as children. */
export function List({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="kit-list" role="list" aria-label={label}>
      {Children.toArray(children).map((child, index) => (
        <li key={isValidElement(child) && child.key !== null ? child.key : index}>{child}</li>
      ))}
    </ul>
  );
}

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Right-aligned detail, e.g. a duration or a count. */
  meta?: string;
  /** Shown before the title, e.g. a small picture. */
  leading?: ReactNode;
  /** Controls after the meta, e.g. an `IconButton`. */
  trailing?: ReactNode;
  /** Marks the row as the current one. */
  current?: boolean;
  /** With `onSelect` the title area is a button; with `href` it is a link; with neither it is plain text. */
  onSelect?: () => void;
  href?: string;
}

/** One row: a title with optional supporting text, detail and controls. */
export function ListRow({ title, subtitle, meta, leading, trailing, current = false, onSelect, href }: ListRowProps) {
  const Link = useLink();
  const body = (
    <>
      {leading ? <span className="kit-row-leading">{leading}</span> : null}
      <span className="kit-row-text">
        <span className="kit-row-title">{title}</span>
        {subtitle ? <span className="kit-row-subtitle">{subtitle}</span> : null}
      </span>
    </>
  );
  return (
    <div className="kit-row" data-current={current || undefined}>
      {onSelect ? (
        <button className="kit-row-main" type="button" onClick={onSelect} aria-current={current ? "true" : undefined}>
          {body}
        </button>
      ) : href ? (
        <Link className="kit-row-main" href={href} aria-current={current ? "true" : undefined}>
          {body}
        </Link>
      ) : (
        <span className="kit-row-main">{body}</span>
      )}
      {meta ? <span className="kit-row-meta">{meta}</span> : null}
      {trailing ? <span className="kit-row-trailing">{trailing}</span> : null}
    </div>
  );
}
