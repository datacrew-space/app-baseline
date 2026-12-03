import type { ReactNode } from "react";

/** The frame of the app: navigation, a scrolling main column, and the player pinned to the bottom. */
export function AppShell({ navigation, player, children }: { navigation: ReactNode; player: ReactNode; children: ReactNode }) {
  return (
    <div className="sr-shell">
      <div className="sr-shell-nav">{navigation}</div>
      <main className="sr-shell-main">
        <div className="sr-shell-content">{children}</div>
      </main>
      <div className="sr-shell-player">{player}</div>
    </div>
  );
}
