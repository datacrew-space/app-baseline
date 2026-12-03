// A small generic icon set. Each icon is drawn on a 24-unit grid as stroked paths; size, stroke width
// and colour come from components.css (`.kit-icon`), so tokens decide how an icon looks.

const PATHS = {
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM16 16l4.5 4.5",
  home: "M4 11l8-7l8 7v9h-5v-6H9v6H4z",
  close: "M6 6l12 12M18 6L6 18",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.6v.4",
  plus: "M12 5v14M5 12h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  "arrow-left": "M19 12H5M11 6l-6 6l6 6",
  "arrow-right": "M5 12h14M13 6l6 6l-6 6",
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

/** An icon from a consumer's own path data, drawn on a 24-unit grid with the kit's look. */
export function IconShape({ path }: { path: string }) {
  return (
    <svg className="kit-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

/** One of the built-in icons. */
export function Icon({ name }: { name: IconName }) {
  return <IconShape path={PATHS[name]} />;
}
