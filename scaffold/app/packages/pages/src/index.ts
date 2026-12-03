import type { ComponentType } from "react";
import { StarterPage } from "./components/StarterPage.js";
import { routes } from "./routes.js";

export { StarterPage } from "./components/StarterPage.js";
export { routes } from "./routes.js";

/** One page of the package: where it lives (relative to wherever a host mounts the package), its title and component. */
export interface PageEntry {
  path: string;
  title: string;
  Page: ComponentType;
}

export const pages: readonly PageEntry[] = [{ path: routes.home, title: "Starter", Page: StarterPage }];
export { InvalidPrefixError, withPrefix } from "./prefix.js";
