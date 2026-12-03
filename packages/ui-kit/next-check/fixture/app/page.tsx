import { AppShell, Card, Grid, Icon, Navigation, PageHeader, Section } from "@datacrew-space/ui-kit";

// A Server Component: it renders kit components and passes no function to them.
export default function Page() {
  return (
    <AppShell navigation={<Navigation brand="Brand" brandHref="/" items={[{ label: "Home", href: "/", icon: <Icon name="home" />, current: true }]} />}>
      <PageHeader title="Home" lead="Rendered on the server." />
      <Section title="Items">
        <Grid label="Items">
          <Card title="Alpha" href="/alpha" />
        </Grid>
      </Section>
    </AppShell>
  );
}
