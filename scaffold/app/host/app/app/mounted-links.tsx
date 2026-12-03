"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { LinkProvider } from "@datacrew-space/ui-kit";
import { withPrefix } from "@app/pages";

/** The path the pages are mounted at: the name of this route folder. */
export const MOUNT = "/app";

// The kit passes each href through untouched, so the host adds the prefix. Only the package's own root-relative
// links change (see withPrefix). next/link is a function, so this provider must live in a "use client" file.
function PrefixedLink({ href, ...rest }: ComponentProps<typeof Link>) {
  return <Link {...rest} href={typeof href === "string" ? withPrefix(MOUNT, href) : href} />;
}

export function MountedLinks({ children }: { children: React.ReactNode }) {
  return <LinkProvider component={PrefixedLink as never}>{children}</LinkProvider>;
}
