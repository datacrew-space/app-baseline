import type { CSSProperties } from "react";

const fraction = (value: number, max: number) => (max > 0 ? Math.min(1, Math.max(0, value / max)) : 0);
// `--sr-fill` says how far along the track is filled. It carries the value being shown, not a style
// choice: the fill's colour, thickness and radius all come from tokens in components.css.
const fill = (value: number, max: number) => ({ "--sr-fill": `${(fraction(value, max) * 100).toFixed(2)}%` }) as CSSProperties;

export interface SliderProps {
  value: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  step?: number;
  /** A spoken form of the value, e.g. "1:05 of 3:20". */
  valueText?: string;
  disabled?: boolean;
}

/** A draggable track: seek position, volume. */
export function Slider({ value, max, onChange, label, step = 1, valueText, disabled }: SliderProps) {
  return (
    <input
      className="sr-slider"
      type="range"
      min={0}
      max={max}
      step={step}
      value={Math.min(value, max)}
      aria-label={label}
      aria-valuetext={valueText}
      disabled={disabled}
      style={fill(value, max)}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  );
}

/** A read-only track showing how far along something is. */
export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div
      className="sr-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction(value, max) * 100)}
      style={fill(value, max)}
    />
  );
}
