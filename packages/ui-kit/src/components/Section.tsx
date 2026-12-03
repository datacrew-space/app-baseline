import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: string;
  eyebrow?: string;
  lead?: string;
  actions?: ReactNode;
  /** A picture beside the title: an image, an `IconShape`, anything that fills a square. */
  media?: ReactNode;
  /** `page` (the default) makes the title the page's one level-1 heading; `section` makes it a level-2 heading with the same look. */
  heading?: "page" | "section";
}

/** The top of a page: an optional small label, the page title, an optional supporting line, media and actions. */
export function PageHeader({ title, eyebrow, lead, actions, media, heading = "page" }: PageHeaderProps) {
  const Heading = heading === "page" ? "h1" : "h2";
  return (
    <header className="kit-page-header">
      {media ? <div className="kit-page-header-media">{media}</div> : null}
      <div className="kit-page-header-text">
        {eyebrow ? <p className="kit-eyebrow">{eyebrow}</p> : null}
        <Heading className="kit-page-title">{title}</Heading>
        {lead ? <p className="kit-lead">{lead}</p> : null}
        {actions ? <div className="kit-actions">{actions}</div> : null}
      </div>
    </header>
  );
}

/** A titled block of a page holding one grid, one list or a short note. */
export function Section({ title, eyebrow, children }: { title: string; eyebrow?: string; children: ReactNode }) {
  return (
    <section className="kit-section">
      {eyebrow ? <p className="kit-eyebrow">{eyebrow}</p> : null}
      <h2 className="kit-section-title">{title}</h2>
      {children}
    </section>
  );
}

/** What a list or grid shows when it has nothing in it. With `tone="problem"` it reports a refusal or an error. */
export function Notice({ title, children, tone = "neutral" }: { title: string; children?: ReactNode; tone?: "neutral" | "problem" }) {
  return (
    <div className="kit-notice" role={tone === "problem" ? "alert" : "status"} data-tone={tone}>
      <p className="kit-notice-title">{title}</p>
      {children ? <div className="kit-notice-body">{children}</div> : null}
    </div>
  );
}

/** Running text: a paragraph in the body face. */
export function Prose({ children }: { children: ReactNode }) {
  return <p className="kit-prose">{children}</p>;
}

/** Blocks of a page stacked with the page's vertical rhythm. AppShell stacks its children already; use this inside other containers. */
export function Stack({ children }: { children: ReactNode }) {
  return <div className="kit-stack">{children}</div>;
}
