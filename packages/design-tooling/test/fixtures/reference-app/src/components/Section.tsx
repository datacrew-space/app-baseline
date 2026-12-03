import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: string;
  eyebrow?: string;
  lead?: string;
  actions?: ReactNode;
  art?: ReactNode;
  /** `page` (the default) makes the title the page's one level-1 heading; `section` makes it a level-2 heading with the same look. */
  heading?: "page" | "section";
}

/** The top of a page: an optional small label, the page title, an optional supporting line, art and actions. */
export function PageHeader({ title, eyebrow, lead, actions, art, heading = "page" }: PageHeaderProps) {
  const Heading = heading === "page" ? "h1" : "h2";
  return (
    <header className="sr-page-header">
      {art ? <div className="sr-page-header-art">{art}</div> : null}
      <div className="sr-page-header-text">
        {eyebrow ? <p className="sr-eyebrow">{eyebrow}</p> : null}
        <Heading className="sr-page-title">{title}</Heading>
        {lead ? <p className="sr-lead">{lead}</p> : null}
        {actions ? <div className="sr-actions">{actions}</div> : null}
      </div>
    </header>
  );
}

/** A titled block of a page holding one grid, one list or a short note. */
export function Section({ title, eyebrow, children }: { title: string; eyebrow?: string; children: ReactNode }) {
  return (
    <section className="sr-section">
      {eyebrow ? <p className="sr-eyebrow">{eyebrow}</p> : null}
      <h2 className="sr-section-title">{title}</h2>
      {children}
    </section>
  );
}

/** What a list or grid shows when it has nothing in it. With `tone="problem"` it reports a refusal or an error. */
export function Notice({ title, children, tone = "neutral" }: { title: string; children?: ReactNode; tone?: "neutral" | "problem" }) {
  return (
    <div className="sr-notice" role={tone === "problem" ? "alert" : "status"} data-tone={tone}>
      <p className="sr-notice-title">{title}</p>
      {children ? <div className="sr-notice-body">{children}</div> : null}
    </div>
  );
}

/** Running text: a paragraph in the body face. */
export function Prose({ children }: { children: ReactNode }) {
  return <p className="sr-prose">{children}</p>;
}

/** Blocks of a page stacked with the page's vertical rhythm. AppShell stacks its children already; use this inside other containers. */
export function Stack({ children }: { children: ReactNode }) {
  return <div className="sr-stack">{children}</div>;
}
