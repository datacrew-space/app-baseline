// First, before anything imports @openuidev/react-lang: see the file.
import "./openui/no-devtools";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// `@tokens` is tokens.css unless SR_TOKENS names another generated token file (see vite.config.ts).
import "@tokens";
import "./theme-assets";
import { App } from "./app/App";
import { Player } from "./player/player";
import { PlayerProvider } from "./player/PlayerProvider";

const player = new Player(new Audio(), import.meta.env.BASE_URL);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlayerProvider player={player}>
      <App />
    </PlayerProvider>
  </StrictMode>,
);
