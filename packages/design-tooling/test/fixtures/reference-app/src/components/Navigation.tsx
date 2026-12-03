import { Icon, type IconName } from "./Icon";

export interface NavigationItem {
  label: string;
  href: string;
  icon: IconName;
  current?: boolean;
}

/** The main navigation: the product name and its destinations. A rail on wide screens, a strip on narrow ones. */
export function Navigation({ brand, brandHref, items }: { brand: string; brandHref: string; items: NavigationItem[] }) {
  return (
    <nav className="sr-nav" aria-label="Main">
      <a className="sr-brand" href={brandHref}>
        {brand}
      </a>
      <ul className="sr-nav-items">
        {items.map((item) => (
          <li key={item.href}>
            <a className="sr-nav-item" href={item.href} aria-current={item.current ? "page" : undefined}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
