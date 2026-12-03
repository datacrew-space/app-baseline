import { Children, type ReactNode } from "react";

/** A bordered list of rows. Pass `ListRow`s as children. */
export function List({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="sr-list" aria-label={label}>
      {Children.toArray(children).map((child, index) => (
        <li key={index}>{child}</li>
      ))}
    </ul>
  );
}

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Right-aligned detail, e.g. a duration. */
  meta?: string;
  /** Shown before the title, e.g. a small piece of art. */
  leading?: ReactNode;
  /** Controls after the meta, e.g. a thumbs-up button. */
  trailing?: ReactNode;
  /** Marks the row as the current one (the track that is playing). */
  current?: boolean;
  /** With `onSelect` the title area is a button; with `href` it is a link; with neither it is plain text. */
  onSelect?: () => void;
  href?: string;
}

/** One row: a title with optional supporting text, detail and controls. */
export function ListRow({ title, subtitle, meta, leading, trailing, current = false, onSelect, href }: ListRowProps) {
  const body = (
    <>
      {leading ? <span className="sr-row-leading">{leading}</span> : null}
      <span className="sr-row-text">
        <span className="sr-row-title">{title}</span>
        {subtitle ? <span className="sr-row-subtitle">{subtitle}</span> : null}
      </span>
    </>
  );
  return (
    <div className="sr-row" data-current={current || undefined}>
      {onSelect ? (
        <button className="sr-row-main" type="button" onClick={onSelect} aria-current={current ? "true" : undefined}>
          {body}
        </button>
      ) : href ? (
        <a className="sr-row-main" href={href} aria-current={current ? "true" : undefined}>
          {body}
        </a>
      ) : (
        <span className="sr-row-main">{body}</span>
      )}
      {meta ? <span className="sr-row-meta">{meta}</span> : null}
      {trailing ? <span className="sr-row-trailing">{trailing}</span> : null}
    </div>
  );
}
