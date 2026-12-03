import { MountedLinks } from "./mounted-links";

// The link wrapper applies here, to the mounted pages only; the host's own routes keep plain links.
export default function MountedLayout({ children }: { children: React.ReactNode }) {
  return <MountedLinks>{children}</MountedLinks>;
}
