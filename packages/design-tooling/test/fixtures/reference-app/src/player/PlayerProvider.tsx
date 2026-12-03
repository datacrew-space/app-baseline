import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { Player, PlayerState } from "./player";

export class PlayerMissing extends Error {
  constructor() {
    super("usePlayer was called outside a PlayerProvider.");
    this.name = "PlayerMissing";
  }
}

const PlayerContext = createContext<Player | null>(null);

export function PlayerProvider({ player, children }: { player: Player; children: ReactNode }) {
  return <PlayerContext.Provider value={player}>{children}</PlayerContext.Provider>;
}

/** The player and its current state. The component re-renders whenever the state changes. */
export function usePlayer(): { player: Player; state: PlayerState } {
  const player = useContext(PlayerContext);
  if (!player) throw new PlayerMissing();
  const state = useSyncExternalStore(player.subscribe, player.getState);
  return { player, state };
}
