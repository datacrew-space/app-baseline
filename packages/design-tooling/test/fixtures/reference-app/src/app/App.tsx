import { AppShell, Navigation, PlayerBar, type NavigationItem } from "../components";
import { GeneratedPage } from "../openui/GeneratedPage";
import { useTransport } from "./connected";
import { CreditsPage, HomePage, NotFoundPage, NowPlayingPage, SearchPage, StationPage } from "./pages";
import { href, useRoute, type Route } from "./router";

const DESTINATIONS: (Omit<NavigationItem, "current"> & { route: Route["name"] })[] = [
  { label: "Home", href: href.home, icon: "home", route: "home" },
  { label: "Search", href: href.search(), icon: "search", route: "search" },
  { label: "Now Playing", href: href.nowPlaying, icon: "note", route: "now-playing" },
  { label: "Generated", href: href.generated(), icon: "sparkle", route: "generated" },
  { label: "Credits", href: href.credits, icon: "info", route: "credits" },
];

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case "home":
      return <HomePage />;
    case "station":
      return <StationPage id={route.id} />;
    case "search":
      return <SearchPage query={route.query} />;
    case "now-playing":
      return <NowPlayingPage />;
    case "generated":
      return <GeneratedPage sample={route.sample} />;
    case "credits":
      return <CreditsPage />;
    case "not-found":
      return <NotFoundPage />;
  }
}

export function App() {
  const route = useRoute();
  const transport = useTransport();
  return (
    <AppShell
      navigation={
        <Navigation
          brand="Reference App"
          brandHref={href.home}
          items={DESTINATIONS.map(({ route: name, ...item }) => ({ ...item, current: name === route.name || (name === "home" && route.name === "station") }))}
        />
      }
      player={<PlayerBar {...transport} nowPlayingHref={href.nowPlaying} idleText="Pick a station to start listening." />}
    >
      <Page route={route} />
    </AppShell>
  );
}
