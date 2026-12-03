// Where Art finds its images: the system's asset manifest (assets.json) says what exists, and the
// lock file (assets.lock.json) says which files were actually made. An entry with no lock record
// has no file, so Art shows the flat tone for it.
import manifestFile from "../../../assets.json";
import lockFile from "../../../assets.lock.json";

interface Manifest {
  assets: { id: string; output: string }[];
}
interface Lock {
  entries: Record<string, { output?: string }>;
}
export interface ArtSource {
  manifest: Manifest;
  lock: Lock;
  /** The app's base URL, as Vite's BASE_URL. */
  base: string;
}

export class ArtOutputNotServed extends Error {
  constructor(id: string, output: string) {
    super(`Asset "${id}" has output "${output}", which is not under demo/public/, so the app cannot serve it.`);
    this.name = "ArtOutputNotServed";
  }
}

const PUBLIC = "demo/public/";
const shipped = (): ArtSource => ({ manifest: manifestFile, lock: lockFile as Lock, base: import.meta.env.BASE_URL });

/** The URL of an asset's image, or undefined when the manifest has no such id or no file was made for it. */
export function resolveArt(id: string, source: ArtSource = shipped()): string | undefined {
  const entry = source.manifest.assets.find((candidate) => candidate.id === id);
  if (!entry || !source.lock.entries[id]) return undefined;
  if (!entry.output.startsWith(PUBLIC)) throw new ArtOutputNotServed(id, entry.output);
  return `${source.base}${entry.output.slice(PUBLIC.length)}`;
}

export interface ArtOrigin {
  id: string;
  service: string;
  checkpoint: string;
  date: string;
  /** True when the fake image service made the file: a stand-in, not a render. */
  placeholder: boolean;
}

/** Where each image came from, in manifest order, read from the lock file. */
export function artOrigins(source: ArtSource = shipped()): ArtOrigin[] {
  const entries = source.lock.entries as Record<string, { service: string; checkpoint: string; date: string }>;
  return source.manifest.assets
    .filter((entry) => entries[entry.id])
    .map((entry) => {
      const { service, checkpoint, date } = entries[entry.id];
      return { id: entry.id, service, checkpoint, date, placeholder: service === "fake" };
    });
}
