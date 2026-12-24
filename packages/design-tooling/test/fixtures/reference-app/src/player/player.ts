// Playback state for the app. `Player` owns one audio element (or anything shaped like one) and
// publishes an immutable state object; React reads it through PlayerProvider.
import { stationById, stationForTrack, trackById, UnknownTrack } from "../data/catalog";

/** The part of HTMLAudioElement the player uses. Tests pass a fake with the same shape. */
export interface AudioPort {
  src: string;
  currentTime: number;
  volume: number;
  readonly duration: number;
  readonly paused: boolean;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
}

export type Feedback = "up" | "down";

export interface PlayerState {
  stationId?: string;
  trackId?: string;
  playing: boolean;
  /** Seconds. */
  position: number;
  /** Seconds. The catalogue's figure until the file reports its own. */
  duration: number;
  /** 0 to 1. */
  volume: number;
  feedback: Readonly<Record<string, Feedback>>;
  error?: string;
}

const BLOCKED = "The browser blocked playback. Press play to start.";
const UNPLAYABLE = "This track could not be played.";
/** `previous` restarts the track when it is further in than this, and goes back a track otherwise. */
const RESTART_AFTER_SECONDS = 3;

export class Player {
  #state: PlayerState;
  #listeners = new Set<() => void>();

  constructor(
    private readonly audio: AudioPort,
    /** Prefixed to each track's `file`, e.g. the app's base URL. */
    private readonly assetBase = "",
  ) {
    this.#state = { playing: false, position: 0, duration: 0, volume: audio.volume, feedback: {} };
    audio.addEventListener("timeupdate", () => this.#set({ position: audio.currentTime }));
    audio.addEventListener("durationchange", () => Number.isFinite(audio.duration) && this.#set({ duration: audio.duration }));
    audio.addEventListener("play", () => this.#set({ playing: true, error: undefined }));
    audio.addEventListener("pause", () => this.#set({ playing: false }));
    audio.addEventListener("ended", () => this.next());
    audio.addEventListener("error", () => this.#set({ playing: false, error: UNPLAYABLE }));
  }

  getState = (): PlayerState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Start a station, at `startTrackId` when given, else at its first track that has no thumbs down. */
  startStation(stationId: string, startTrackId?: string): void {
    const station = stationById(stationId);
    if (startTrackId !== undefined && !station.trackIds.includes(startTrackId)) throw new UnknownTrack(startTrackId);
    const trackId = startTrackId ?? station.trackIds.find((id) => this.#state.feedback[id] !== "down") ?? station.trackIds[0];
    this.#set({ stationId });
    this.#load(trackId);
  }

  /** Play one track, continuing afterwards with the first station that includes it. */
  playTrack(trackId: string): void {
    this.startStation(stationForTrack(trackId).id, trackId);
  }

  toggle(): void {
    if (!this.#state.trackId) return;
    if (this.audio.paused) this.#play();
    else this.audio.pause();
  }

  next(): void {
    this.#step(1);
  }

  /** Back to the start of the track; from the first few seconds, back to the previous track. */
  previous(): void {
    if (!this.#state.trackId) return;
    if (this.audio.currentTime > RESTART_AFTER_SECONDS) this.seek(0);
    else this.#step(-1);
  }

  seek(seconds: number): void {
    if (!this.#state.trackId) return;
    const position = Math.min(Math.max(0, seconds), this.#state.duration);
    this.audio.currentTime = position;
    this.#set({ position });
  }

  setVolume(volume: number): void {
    const clamped = Math.min(1, Math.max(0, volume));
    this.audio.volume = clamped;
    this.#set({ volume: clamped });
  }

  /** Mark the current track liked; a second press clears the mark. */
  thumbUp(): void {
    const { trackId, feedback } = this.#state;
    if (!trackId) return;
    const { [trackId]: current, ...rest } = feedback;
    this.#set({ feedback: current === "up" ? rest : { ...rest, [trackId]: "up" } });
  }

  /** Mark the current track disliked and skip it. Stations no longer play it. */
  thumbDown(): void {
    const { trackId, feedback } = this.#state;
    if (!trackId) return;
    this.#set({ feedback: { ...feedback, [trackId]: "down" } });
    this.next();
  }

  /** Move through the station, wrapping round and passing over thumbs-down tracks. Stops when none is left. */
  #step(direction: 1 | -1): void {
    const { stationId, trackId, feedback } = this.#state;
    if (!stationId || !trackId) return;
    const ids = stationById(stationId).trackIds;
    const from = ids.indexOf(trackId);
    for (let offset = 1; offset <= ids.length; offset += 1) {
      const candidate = ids[(from + direction * offset + ids.length * offset) % ids.length];
      if (feedback[candidate] !== "down") return this.#load(candidate);
    }
    this.audio.pause();
    this.#set({ playing: false });
  }

  #load(trackId: string): void {
    const track = trackById(trackId);
    this.audio.src = this.assetBase + track.file;
    this.#set({ trackId, position: 0, duration: track.durationSeconds, error: undefined });
    this.#play();
  }

  #play(): void {
    this.audio.play().catch((error: unknown) => {
      // AbortError: this play() was overtaken by a newer load or a pause. Nothing went wrong.
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (error instanceof DOMException && error.name === "NotAllowedError") return this.#set({ playing: false, error: BLOCKED });
      if (error instanceof DOMException && error.name === "NotSupportedError") return this.#set({ playing: false, error: UNPLAYABLE });
      throw error;
    });
  }

  #set(patch: Partial<PlayerState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
