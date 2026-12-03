import type { ReactNode } from "react";

/** The frame of the app: navigation, a scrolling main column, and an optional footer pinned to the bottom. */
export function AppShell({ navigation, footer, children }: { navigation: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="kit-shell">
      <div className="kit-shell-nav">{navigation}</div>
      <main className="kit-shell-main">
        <div className="kit-shell-content">{children}</div>
      </main>
      {footer ? <div className="kit-shell-footer">{footer}</div> : null}
    </div>
  );
}
