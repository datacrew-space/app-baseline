import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

type Variant = "primary" | "quiet";

export interface ButtonProps {
  children: ReactNode;
  onClick?: () => void;
  /** `primary` is the filled accent control; use one per view. `quiet` is outlined. */
  variant?: Variant;
  icon?: IconName;
  disabled?: boolean;
}

/** A text button. */
export function Button({ children, onClick, variant = "quiet", icon, disabled }: ButtonProps) {
  return (
    <button className="sr-button" type="button" data-variant={variant} onClick={onClick} disabled={disabled}>
      {icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </button>
  );
}

export interface IconButtonProps {
  icon: IconName;
  /** Read by assistive technology and shown as the tooltip; the icon itself is decorative. */
  label: string;
  onClick?: () => void;
  variant?: Variant;
  size?: "regular" | "large";
  /** For a toggle (thumbs up): sets aria-pressed and the pressed look. */
  pressed?: boolean;
  disabled?: boolean;
}

/** A round button that shows only an icon. */
export function IconButton({ icon, label, onClick, variant = "quiet", size = "regular", pressed, disabled }: IconButtonProps) {
  return (
    <button
      className="sr-icon-button"
      type="button"
      data-variant={variant}
      data-size={size}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name={icon} />
    </button>
  );
}
