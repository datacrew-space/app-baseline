"use client";

import Link from "next/link";
import { LinkProvider } from "@datacrew-space/ui-kit";

// next/link is a function, and a Server Component cannot pass a function to a Client Component, so the
// provider lives in this "use client" file and the server layout renders it.
export function KitLinks({ children }: { children: React.ReactNode }) {
  return <LinkProvider component={Link}>{children}</LinkProvider>;
}
