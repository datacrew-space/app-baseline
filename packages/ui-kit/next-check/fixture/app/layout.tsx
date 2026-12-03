import "./globals.css";
import { KitLinks } from "./kit-links";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <KitLinks>{children}</KitLinks>
      </body>
    </html>
  );
}
