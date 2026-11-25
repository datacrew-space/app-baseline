// A hash router: the demo is static files, so every address must work without a server.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { withViewTransition } from "./view-transition";

export type Route =
  | { name: "home" }
  | { name: "station"; id: string }
  | { name: "search"; query: string }
  | { name: "now-playing" }
  | { name: "generated"; sample: string }
  | { name: "credits" }
  | { name: "not-found" };

export const href = {
  home: "#/",
  station: (id: string) => `#/station/${encodeURIComponent(id)}`,
  search: (query = "") => (query ? `#/search?q=${encodeURIComponent(query)}` : "#/search"),
  nowPlaying: "#/now-playing",
  generated: (sample = "") => (sample ? `#/generated/${encodeURIComponent(sample)}` : "#/generated"),
  credits: "#/credits",
};

export function parseRoute(hash: string): Route {
  const [path, queryString = ""] = hash.replace(/^#/, "").split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const [head, arg, ...rest] = parts;
  if (rest.length > 0) return { name: "not-found" };
  if (head === undefined) return { name: "home" };
  if (head === "station" && arg) return { name: "station", id: arg };
  if (head === "search" && !arg) return { name: "search", query: new URLSearchParams(queryString).get("q") ?? "" };
  if (head === "now-playing" && !arg) return { name: "now-playing" };
  if (head === "generated") return { name: "generated", sample: arg ?? "" };
  if (head === "credits" && !arg) return { name: "credits" };
  return { name: "not-found" };
}

/**
 * The current route. A change into or out of now-playing runs inside a view transition, so the art
 * moves between the bar and the full view (see components.css). Every other change is a plain cut,
 * so typing in the search field starts none.
 */
export function useRoute(): Route {
  const [hash, setHash] = useState(() => window.location.hash);
  const shown = useRef(hash);
  useEffect(() => {
    // `show` runs late when a view transition defers it, so it reads the address when it runs, not
    // the one that raised the event: two quick changes must end on the last address.
    const show = () => {
      const current = window.location.hash;
      shown.current = current;
      flushSync(() => setHash(current));
    };
    const onChange = () => {
      const artMoves = parseRoute(shown.current).name === "now-playing" || parseRoute(window.location.hash).name === "now-playing";
      if (artMoves) withViewTransition(show);
      else show();
    };
    window.addEventListener("hashchange", onChange);
    // The address may have changed between the first render and this subscription.
    if (window.location.hash !== shown.current) onChange();
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return parseRoute(hash);
}

export function navigate(to: string): void {
  window.location.hash = to;
}

/** Change the address without adding a history entry, e.g. on each keystroke in the search field. */
export function replaceRoute(to: string): void {
  window.history.replaceState(null, "", to);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}
