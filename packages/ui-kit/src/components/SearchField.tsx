"use client";

import { IconButton } from "./Button.js";
import { Icon } from "./Icon.js";

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Names the field for assistive technology; it is not shown. */
  label: string;
  placeholder?: string;
}

/** A search input with a clear control. */
export function SearchField({ value, onChange, label, placeholder }: SearchFieldProps) {
  return (
    <div className="kit-search" role="search">
      <Icon name="search" />
      <input
        className="kit-search-input"
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? <IconButton icon={<Icon name="close" />} label="Clear search" onClick={() => onChange("")} /> : null}
    </div>
  );
}
