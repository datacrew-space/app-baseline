"use client";

import { createContext, useContext, type ComponentPropsWithoutRef, type ComponentType, type ReactNode } from "react";

/** What the kit asks of a link component: an anchor's props with a required `href`. `next/link` fits. */
export type LinkComponent = ComponentType<ComponentPropsWithoutRef<"a"> & { href: string }>;

const PlainLink: LinkComponent = (props) => <a {...props} />;
const LinkContext = createContext<LinkComponent>(PlainLink);

/**
 * Every anchor the kit renders goes through the link component given here, so a host can supply
 * `next/link` or add a path prefix. Without a provider the anchor is a plain `a`. The kit passes each
 * `href` through untouched.
 *
 * `component` is a function, and a function cannot cross from a Server Component to a Client Component
 * (the Next.js App Router refuses it at build time). In Next.js, create the provider inside a file that starts
 * with "use client" (see the README) and render that file from the server layout.
 */
export function LinkProvider({ component, children }: { component: LinkComponent; children: ReactNode }) {
  return <LinkContext.Provider value={component}>{children}</LinkContext.Provider>;
}

/** The link component in force. */
export function useLink(): LinkComponent {
  return useContext(LinkContext);
}
