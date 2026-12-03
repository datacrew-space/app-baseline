// One block per component: what it renders, what it does when used, and how it is named for assistive
// technology. How it looks is covered by tokens-only.test.ts.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppShell,
  Button,
  Card,
  Grid,
  Icon,
  ICON_NAMES,
  IconButton,
  IconShape,
  LinkProvider,
  List,
  ListRow,
  Navigation,
  Notice,
  PageHeader,
  Progress,
  Prose,
  SearchField,
  Section,
  Slider,
  Stack,
  type LinkComponent,
} from "../src/index.js";

afterEach(cleanup);

describe("Button", () => {
  it("runs its action when pressed and shows its label", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is quiet unless asked to be primary, and can carry an icon", () => {
    render(
      <>
        <Button>Quiet</Button>
        <Button variant="primary" icon={<Icon name="plus" />}>
          Loud
        </Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Quiet" }).dataset.variant).toBe("quiet");
    const loud = screen.getByRole("button", { name: "Loud" });
    expect(loud.dataset.variant).toBe("primary");
    expect(loud.querySelector("svg")).not.toBeNull();
  });

  it("does nothing when disabled", () => {
    const onClick = vi.fn();
    render(
      <Button onClick={onClick} disabled>
        Off
      </Button>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("IconButton", () => {
  it("is named by its label, since the icon is hidden from assistive technology", () => {
    const onClick = vi.fn();
    render(<IconButton icon={<Icon name="close" />} label="Dismiss" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Dismiss" });
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("reports a toggle's state, and has no pressed state when it is not a toggle", () => {
    render(
      <>
        <IconButton icon={<Icon name="check" />} label="On" pressed />
        <IconButton icon={<Icon name="close" />} label="Off" pressed={false} />
        <IconButton icon={<Icon name="info" />} label="Plain" />
      </>,
    );
    expect(screen.getByRole("button", { name: "On" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Off" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Plain" }).hasAttribute("aria-pressed")).toBe(false);
  });
});

describe("Icon and IconShape", () => {
  it("draws every icon in the built-in set", () => {
    expect(ICON_NAMES.length).toBeGreaterThan(5);
    for (const name of ICON_NAMES) {
      const { container } = render(<Icon name={name} />);
      expect(container.querySelector("path")?.getAttribute("d"), name).toBeTruthy();
    }
  });

  it("draws a consumer's own path with the same look, hidden from assistive technology", () => {
    const { container } = render(<IconShape path="M2 2h20v20H2z" />);
    expect(container.querySelector("path")?.getAttribute("d")).toBe("M2 2h20v20H2z");
    const svg = container.querySelector("svg") as SVGElement;
    expect(svg.getAttribute("class")).toBe("kit-icon");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Card", () => {
  it("links to its destination and shows title and supporting text", () => {
    render(<Card title="Alpha" subtitle="First of three" href="/alpha" />);
    const link = screen.getByRole("link", { name: /Alpha/ });
    expect(link.getAttribute("href")).toBe("/alpha");
    expect(link.textContent).toContain("First of three");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows media inside the link and an action beside it, not inside it", () => {
    render(<Card title="Alpha" href="/alpha" media={<span data-testid="media" />} action={<Button>Open</Button>} />);
    const link = screen.getByRole("link", { name: /Alpha/ });
    expect(within(link).getByTestId("media")).toBeTruthy();
    const action = screen.getByRole("button", { name: "Open" });
    expect(link.contains(action)).toBe(false);
  });
});

describe("List and ListRow", () => {
  it("renders one list item per row, in order", () => {
    render(
      <List label="Entries">
        <ListRow title="One" />
        <ListRow title="Two" subtitle="Second" meta="1:01" />
      </List>,
    );
    const items = within(screen.getByRole("list", { name: "Entries" })).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["One", "TwoSecond1:01"]);
  });

  it("is a button with onSelect, a link with href, and plain text with neither", () => {
    const onSelect = vi.fn();
    render(
      <List>
        <ListRow title="Pick me" onSelect={onSelect} />
        <ListRow title="Go there" href="https://example.org/" />
        <ListRow title="Just text" />
      </List>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pick me" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Go there" }).getAttribute("href")).toBe("https://example.org/");
    expect(screen.getByText("Just text").closest("button, a")).toBeNull();
  });

  it("marks the current row and no other", () => {
    render(
      <List>
        <ListRow title="Here" current onSelect={() => {}} />
        <ListRow title="Elsewhere" onSelect={() => {}} />
      </List>,
    );
    expect(screen.getByRole("button", { name: "Here" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Elsewhere" }).hasAttribute("aria-current")).toBe(false);
  });

  it("shows leading and trailing content around the title", () => {
    render(
      <List>
        <ListRow title="Row" leading={<span data-testid="lead" />} trailing={<Button>Go</Button>} />
      </List>,
    );
    expect(screen.getByTestId("lead")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go" })).toBeTruthy();
  });
});

describe("Grid", () => {
  it("wraps each child in a list item", () => {
    render(
      <Grid label="Cards">
        <Card title="A" href="#a" />
        <Card title="B" href="#b" />
        <Card title="C" href="#c" />
      </Grid>,
    );
    expect(within(screen.getByRole("list", { name: "Cards" })).getAllByRole("listitem")).toHaveLength(3);
  });
});

describe("Navigation", () => {
  const items = [
    { label: "Home", href: "/", icon: <Icon name="home" />, current: true },
    { label: "Search", href: "/search", icon: <Icon name="search" /> },
  ];

  it("is a named landmark with the brand and one link per destination", () => {
    render(<Navigation brand="Brand" brandHref="/" items={items} />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Brand", "Home", "Search"]);
  });

  it("marks exactly the current destination", () => {
    render(<Navigation brand="Brand" brandHref="/" items={items} />);
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Search" }).hasAttribute("aria-current")).toBe(false);
  });
});

describe("links go through the host's link component", () => {
  const Prefixed: LinkComponent = ({ href, ...rest }) => <a {...rest} href={href} data-via="host" />;

  it("every anchor of Card, ListRow and Navigation uses it, and the href is passed untouched", () => {
    render(
      <LinkProvider component={Prefixed}>
        <Navigation brand="Brand" brandHref="/b?x=1#top" items={[{ label: "Home", href: "../rel", icon: <Icon name="home" /> }]} />
        <Card title="Card" href="/card/" />
        <List>
          <ListRow title="Row" href="https://example.org/a b" />
        </List>
      </LinkProvider>,
    );
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const link of links) expect(link.getAttribute("data-via")).toBe("host");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/b?x=1#top", "../rel", "/card/", "https://example.org/a b"]);
  });

  it("without a provider every anchor is a plain a element", () => {
    render(<Card title="Card" href="/card" />);
    expect(screen.getByRole("link").hasAttribute("data-via")).toBe(false);
  });
});

describe("SearchField", () => {
  it("reports each change and is named by its label", () => {
    const onChange = vi.fn();
    render(<SearchField label="Search items" value="" onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "box" } });
    expect(onChange).toHaveBeenCalledWith("box");
  });

  it("offers a clear control only when there is something to clear", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SearchField label="Search" value="" onChange={onChange} />);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    rerender(<SearchField label="Search" value="box" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onChange).toHaveBeenCalledWith("");
  });
});

describe("Slider and Progress", () => {
  it("reports the value it is dragged to, as a number", () => {
    const onChange = vi.fn();
    render(<Slider label="Position" value={10} max={200} onChange={onChange} valueText="10 of 200" />);
    const slider = screen.getByRole("slider", { name: "Position" });
    expect(slider.getAttribute("aria-valuetext")).toBe("10 of 200");
    fireEvent.change(slider, { target: { value: "120" } });
    expect(onChange).toHaveBeenCalledWith(120);
  });

  it("fills the track in proportion to the value, and not at all when max is 0", () => {
    const { rerender } = render(<Slider label="Position" value={50} max={200} onChange={() => {}} />);
    expect((screen.getByRole("slider") as HTMLElement).style.getPropertyValue("--kit-fill")).toBe("25.00%");
    rerender(<Slider label="Position" value={50} max={0} onChange={() => {}} />);
    expect((screen.getByRole("slider") as HTMLElement).style.getPropertyValue("--kit-fill")).toBe("0.00%");
  });

  it("progress reports a percentage and clamps a value past the end", () => {
    const { rerender } = render(<Progress label="Done" value={38} max={100} />);
    expect(screen.getByRole("progressbar", { name: "Done" }).getAttribute("aria-valuenow")).toBe("38");
    rerender(<Progress label="Done" value={500} max={100} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
  });
});

describe("PageHeader, Section, Notice, Prose, Stack", () => {
  it("gives a page one level-1 heading and a section a level-2 heading", () => {
    render(
      <Stack>
        <PageHeader eyebrow="Group" title="Alpha" lead="A short line" actions={<Button>Edit</Button>} media={<span data-testid="media" />} />
        <Section title="Details" eyebrow="More">
          <Prose>Three items.</Prose>
        </Section>
      </Stack>,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Alpha"]);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Details");
    expect(screen.getByTestId("media")).toBeTruthy();
    expect(screen.getByText("Three items.")).toBeTruthy();
  });

  it("a header can take a level-2 heading with the same look", () => {
    render(<PageHeader title="Inner" heading="section" />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Inner");
  });

  it("a notice is a status, and an alert when it reports a problem", () => {
    render(
      <>
        <Notice title="Nothing here">Try something else.</Notice>
        <Notice title="Refused" tone="problem" />
      </>,
    );
    expect(screen.getByRole("status").textContent).toBe("Nothing hereTry something else.");
    expect(screen.getByRole("alert").textContent).toBe("Refused");
  });
});

describe("AppShell", () => {
  it("places navigation, one main region and an optional footer", () => {
    render(
      <AppShell navigation={<Navigation brand="Brand" brandHref="/" items={[]} />} footer={<p>Footer text</p>}>
        <PageHeader title="Home" />
      </AppShell>,
    );
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(within(screen.getByRole("main")).getByRole("heading", { level: 1 }).textContent).toBe("Home");
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    expect(screen.getByText("Footer text")).toBeTruthy();
  });

  it("renders no footer region when none is given", () => {
    const { container } = render(
      <AppShell navigation={<span />}>
        <p>Body</p>
      </AppShell>,
    );
    expect(container.querySelector(".kit-shell-footer")).toBeNull();
  });
});

describe("no component accepts a class or a style", () => {
  it("a stray className or style prop never reaches the DOM", () => {
    // @ts-expect-error className is not a prop of Notice
    const { container } = render(<Notice title="T" className="x" style={{ color: "red" }} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe("kit-notice");
    expect(root.getAttribute("style")).toBeNull();
  });
});

describe("keys and roles", () => {
  it("List and Grid keep a child's DOM node when children are reordered by their own keys", () => {
    const rows = (order: string[]) => (
      <List>
        {order.map((name) => (
          <ListRow key={name} title={name} />
        ))}
      </List>
    );
    const { rerender } = render(rows(["a", "b"]));
    const first = screen.getByText("a").closest("li");
    rerender(rows(["b", "a"]));
    expect(screen.getByText("a").closest("li")).toBe(first);

    const cards = (order: string[]) => (
      <Grid>
        {order.map((name) => (
          <Card key={name} title={name} href={`#${name}`} />
        ))}
      </Grid>
    );
    cleanup();
    const view = render(cards(["a", "b"]));
    const tile = screen.getByText("a").closest("li");
    view.rerender(cards(["b", "a"]));
    expect(screen.getByText("a").closest("li")).toBe(tile);
  });

  it("Navigation accepts two items with the same href without a duplicate key warning", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Navigation
        brand="B"
        brandHref="/"
        items={[
          { label: "One", href: "/same", icon: <Icon name="home" /> },
          { label: "Two", href: "/same", icon: <Icon name="info" /> },
        ]}
      />,
    );
    expect(screen.getAllByRole("link")).toHaveLength(3);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("every list the kit draws has an explicit list role, since the stylesheet removes the markers", () => {
    const { container } = render(
      <>
        <Grid>
          <Card title="A" href="#a" />
        </Grid>
        <List>
          <ListRow title="R" />
        </List>
        <Navigation brand="B" brandHref="/" items={[{ label: "One", href: "/one", icon: <Icon name="home" /> }]} />
      </>,
    );
    const lists = [...container.querySelectorAll("ul")];
    expect(lists).toHaveLength(3);
    for (const list of lists) expect(list.getAttribute("role")).toBe("list");
  });
});

describe("SearchField focus", () => {
  it("returns focus to the input after the clear control is used", () => {
    const Harness = () => {
      const [value, setValue] = useState("box");
      return <SearchField label="Search" value={value} onChange={setValue} />;
    };
    render(<Harness />);
    const clear = screen.getByRole("button", { name: "Clear search" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search" }));
  });
});
