import { AppShell, Icon, Navigation, PageHeader, Prose, Section } from "@datacrew-space/ui-kit";
import { routes } from "../routes.js";
import { Counter } from "./Counter.js";

/** The starter's one page. It takes every look from the kit's tokens and every link from the kit's link provider. */
export function StarterPage() {
  return (
    <AppShell
      navigation={
        <Navigation
          brand="Starter"
          brandHref={routes.home}
          items={[{ label: "Home", href: routes.home, icon: <Icon name="home" />, current: true }]}
        />
      }
    >
      <PageHeader title="Starter" lead="A page built only from the kit, styled only by tokens." />
      <Section title="Try it">
        <Prose>The button below works only after the page has hydrated in the browser.</Prose>
        <Counter />
      </Section>
    </AppShell>
  );
}
