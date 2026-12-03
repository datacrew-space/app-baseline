import { useState } from "react";
import { resolveArt } from "./art-assets";

export const TONES = ["blush", "sage", "sky", "sand", "lilac"] as const;
export type Tone = (typeof TONES)[number];

/**
 * Cover art. It is a token-coloured tile, and when `asset` names an image in the system's asset
 * manifest it shows that image, in greyscale and tinted from two token colours (see components.css).
 * An unknown id, an entry with no file, or a file that fails to load leaves the flat tone showing.
 */
export function Art({ tone, asset, size = "fill" }: { tone: Tone; asset?: string; size?: "fill" | "thumb" | "hero" }) {
  const [failed, setFailed] = useState<string>();
  const src = asset && failed !== asset ? resolveArt(asset) : undefined;
  return (
    <span className="sr-art" data-tone={tone} data-size={size} data-image={src ? "" : undefined} aria-hidden="true">
      {src ? <img className="sr-art-image" src={src} alt="" onError={() => setFailed(asset)} /> : null}
    </span>
  );
}
