import { Children, isValidElement, type ReactNode } from "react";

/** A responsive grid. It fits as many columns as the `size.card-min` token allows. Pass `Card`s as children. */
export function Grid({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="kit-grid" role="list" aria-label={label}>
      {Children.toArray(children).map((child, index) => (
        <li key={isValidElement(child) && child.key !== null ? child.key : index}>{child}</li>
      ))}
    </ul>
  );
}
