// The icon set. Each icon is drawn here on a 24-unit grid as stroked paths; size, stroke width
// and colour come from components.css (`.sr-icon`), so tokens decide how an icon looks.
// None of these shapes is taken from a reference site.

const PATHS = {
  play: "M8 5.5v13l11-6.5z",
  pause: "M8 5v14M16 5v14",
  next: "M6 5.5v13l9-6.5zM18 5v14",
  previous: "M18 5.5v13L9 12zM6 5v14",
  "thumb-up": "M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.5 2.5V10h4.6c1.2 0 2.1 1.1 1.9 2.3l-1 6c-.2 1-1 1.7-2 1.7H7",
  "thumb-down": "M7 13V4H4v9zM7 13l4 7c1.5 0 2.5-1 2.5-2.5V14h4.6c1.2 0 2.1-1.1 1.9-2.3l-1-6c-.2-1-1-1.7-2-1.7H7",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM16 16l4.5 4.5",
  home: "M4 11l8-7l8 7v9h-5v-6H9v6H4z",
  radio: "M4 9h16v11H4zM7 9l9-5M8.5 14.5a2 2 0 1 0 0 .01M14 13h3.5M14 16.5h3.5",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 16l.7 2l2 .7l-2 .7l-.7 2l-.7-2l-2-.7l2-.7z",
  note: "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-2.5-2.5H9M19 16a2.5 2.5 0 1 1-2.5-2.5H19",
  close: "M6 6l12 12M18 6L6 18",
  volume: "M4 10v4h3.5L12 18V6L7.5 10zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.6v.4",
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="sr-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
