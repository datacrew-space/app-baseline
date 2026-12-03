"use client";

import type { ReactNode } from "react";
import { useLink } from "./Link.js";

export interface NavigationItem {
  label: string;
  href: string;
  /** Usually an `Icon` or `IconShape`. */
  icon: ReactNode;
  current?: boolean;
}

/** The main navigation: the product name and its destinations. A rail on wide screens, a strip on narrow ones. */
export function Navigation({ brand, brandHref, items }: { brand: string; brandHref: string; items: NavigationItem[] }) {
  const Link = useLink();
  return (
    <nav className="kit-nav" aria-label="Main">
      <Link className="kit-brand" href={brandHref}>
        {brand}
      </Link>
      <ul className="kit-nav-items" role="list">
        {items.map((item, index) => (
          <li key={`${index}:${item.href}`}>
            <Link className="kit-nav-item" href={item.href} aria-current={item.current ? "page" : undefined}>
              {item.icon}
              <span>{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
