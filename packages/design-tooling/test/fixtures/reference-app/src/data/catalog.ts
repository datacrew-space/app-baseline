// What the app can play. Track records come from a tracks.json that this fixture does not carry
// (lint-only source). Stations and tracks are invented sample data.
import type { Tone } from "../components/Art";
import trackRecords from "./tracks.json";

export interface Track {
  id: string;
  title: string;
  artist: string;
  durationSeconds: number;
  /** Path under the app's base URL. */
  file: string;
  licence: string;
  licenceUrl: string;
  source: string;
  credit: string;
  tone: Tone;
}

export interface Station {
  id: string;
  name: string;
  /** One line on what the station is for. */
  seed: string;
  tone: Tone;
  /** An id in the asset manifest. Desk Hours has none on purpose: it shows the flat tone. */
  asset?: string;
  trackIds: string[];
}

export class UnknownStation extends Error {
  constructor(id: string) {
    super(`There is no station "${id}".`);
    this.name = "UnknownStation";
  }
}

export class UnknownTrack extends Error {
  constructor(id: string) {
    super(`There is no track "${id}".`);
    this.name = "UnknownTrack";
  }
}

const TRACK_TONES: Record<string, Tone> = {
  "track-one": "sand",
  "track-two": "sky",
  "track-three": "lilac",
  "track-four": "blush",
  "track-five": "sage",
  "track-six": "sand",
};

export const tracks: Track[] = trackRecords.map((record) => {
  const tone = TRACK_TONES[record.id];
  if (!tone) throw new UnknownTrack(record.id);
  return { ...record, tone };
});

export const stations: Station[] = [
  { id: "slow-morning", name: "Slow Morning", seed: "Unhurried instrumentals for the first coffee", tone: "sand", asset: "station-slow-morning", trackIds: ["track-one", "track-five", "track-two"] },
  { id: "music-box", name: "Music Box", seed: "Small, bright melodies", tone: "lilac", asset: "station-music-box", trackIds: ["track-three", "track-four", "track-six"] },
  { id: "window-seat", name: "Window Seat", seed: "Something to watch the street go by to", tone: "sky", asset: "station-window-seat", trackIds: ["track-two", "track-five", "track-three", "track-one"] },
  { id: "bright-side", name: "Bright Side", seed: "Upbeat and a little silly", tone: "blush", asset: "station-bright-side", trackIds: ["track-six", "track-four", "track-one"] },
  { id: "desk-hours", name: "Desk Hours", seed: "Steady company for getting things done", tone: "sage", trackIds: ["track-five", "track-two", "track-one", "track-four"] },
];

export const TRACK_IDS = tracks.map((track) => track.id);
export const STATION_IDS = stations.map((station) => station.id);

export function trackById(id: string): Track {
  const track = tracks.find((candidate) => candidate.id === id);
  if (!track) throw new UnknownTrack(id);
  return track;
}

export function stationById(id: string): Station {
  const station = stations.find((candidate) => candidate.id === id);
  if (!station) throw new UnknownStation(id);
  return station;
}

/** The first station that plays a track, so a track picked on its own still has somewhere to continue. */
export function stationForTrack(trackId: string): Station {
  const station = stations.find((candidate) => candidate.trackIds.includes(trackId));
  if (!station) throw new UnknownTrack(trackId);
  return station;
}

/** Case-insensitive match on station name and description, and on track title and artist. An empty query matches nothing. */
export function searchCatalog(query: string): { stations: Station[]; tracks: Track[] } {
  const needle = query.trim().toLowerCase();
  if (!needle) return { stations: [], tracks: [] };
  const has = (...fields: string[]) => fields.some((field) => field.toLowerCase().includes(needle));
  return {
    stations: stations.filter((station) => has(station.name, station.seed)),
    tracks: tracks.filter((track) => has(track.title, track.artist)),
  };
}
