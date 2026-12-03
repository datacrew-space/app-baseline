"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { LinkProvider } from "@datacrew-space/ui-kit";

// Adds the app's path prefix to every kit link. next/link is a function, so this provider must live in a
// "use client" file: a Server Component cannot pass a function to a Client Component.
function PrefixedLink({ href, ...rest }: ComponentProps<typeof Link>) {
  return <Link {...rest} href={`/docs${href}`} data-via="prefix" />;
}

export function KitLinks({ children }: { children: React.ReactNode }) {
  return <LinkProvider component={PrefixedLink as never}>{children}</LinkProvider>;
}
