"use client";

import Link from "next/link";
import { LinkProvider, type LinkComponent } from "@datacrew-space/ui-kit";
// The subpath, not "@app/pages": this is a client file, and the package root also exports the page components.
import { withPrefix } from "@app/pages/prefix";

/** The path the pages are mounted at: the name of this route folder. */
export const MOUNT = "/app";

// The kit passes each href through untouched, so the host adds the prefix. Only the package's own root-relative
// links change (see withPrefix). next/link is a function, so this provider must live in a "use client" file.
const PrefixedLink: LinkComponent = ({ href, ...rest }) => <Link {...rest} href={withPrefix(MOUNT, href)} />;

export function MountedLinks({ children }: { children: React.ReactNode }) {
  return <LinkProvider component={PrefixedLink}>{children}</LinkProvider>;
}
