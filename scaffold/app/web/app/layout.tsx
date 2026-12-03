import type { Metadata } from "next";
import "./globals.css";
import { KitLinks } from "./kit-links";

export const metadata: Metadata = { title: "Starter" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <KitLinks>{children}</KitLinks>
      </body>
    </html>
  );
}
