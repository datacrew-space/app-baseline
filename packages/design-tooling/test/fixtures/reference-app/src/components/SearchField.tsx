import { IconButton } from "./Button";
import { Icon } from "./Icon";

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
    <div className="sr-search" role="search">
      <Icon name="search" />
      <input
        className="sr-search-input"
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? <IconButton icon="close" label="Clear search" onClick={() => onChange("")} /> : null}
    </div>
  );
}
