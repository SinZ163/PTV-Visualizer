import { createMemo, createSignal } from "solid-js";
import type { LoadedTrips } from "../map/layers";
import {
  dayIndex,
  loadTripSchedule,
  SECONDS_PER_DAY,
  type TripManifest,
} from "../map/trips";

/** 08:00, a busy time, so vehicles are on screen as soon as a date is picked. */
export const DEFAULT_START_SECONDS = 8 * 3600;
export const PLAYBACK_SPEEDS = [1, 10, 60, 300, 900] as const;
export const DEFAULT_SPEED = 60;

const TRAIL_SECONDS_AT_REALTIME = 5;
const MIN_TRAIL_SECONDS = 4;
const MAX_TRAIL_SECONDS = 1200;

/**
 * Trail length in simulated seconds for a playback speed: 5 * speed^(0.91 - 0.018 ln speed),
 * a power law whose exponent eases off at high speeds. About 5 s at 1x (a vehicle
 * length), 37 s at 10x, 154 s at 60x, 500 s at 300x and 1060 s at 900x. The same for
 * every mode, so faster vehicles draw longer trails.
 */
export function trailLengthForSpeed(speed: number): number {
  const logSpeed = Math.log(Math.max(speed, 1));
  const seconds = TRAIL_SECONDS_AT_REALTIME * Math.exp(logSpeed * (0.91 - 0.018 * logSpeed));
  return Math.min(Math.max(seconds, MIN_TRAIL_SECONDS), MAX_TRAIL_SECONDS);
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Timeline state: the selected service date, the playback clock (seconds after that
 * day's midnight, past 24:00 for late trips) and each mode's trips as they load.
 */
export function createPlayback() {
  const [manifest, setManifest] = createSignal<TripManifest | null>(null);
  const [date, setDate] = createSignal<string | null>(null);
  const [time, setTime] = createSignal(DEFAULT_START_SECONDS);
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeed] = createSignal<number>(DEFAULT_SPEED);
  const [trips, setTrips] = createSignal<LoadedTrips[]>([]);
  const [pendingModes, setPendingModes] = createSignal(0);
  const trailLength = createMemo(() => trailLengthForSpeed(speed()));

  /** End of the slider: the day's last arrival across modes, rounded up to the hour. */
  const end = createMemo(() => {
    const current = manifest();
    const selected = date();
    if (!current || !selected) return SECONDS_PER_DAY;
    const day = dayIndex(current, selected);
    const latest = Math.max(SECONDS_PER_DAY, ...current.modes.map((mode) => mode.endPerDay[day] ?? 0));
    return Math.ceil(latest / 3600) * 3600;
  });

  let frame = 0;
  let lastFrameTime = 0;
  const tick = (now: number) => {
    const elapsed = Math.min(now - lastFrameTime, 250) / 1000;
    lastFrameTime = now;
    const next = time() + elapsed * speed();
    if (next >= end()) {
      setTime(end());
      pause();
      return;
    }
    setTime(next);
    frame = requestAnimationFrame(tick);
  };

  function startClock() {
    setPlaying(true);
    if (frame) return;
    lastFrameTime = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function play() {
    if (time() >= end()) setTime(0);
    startClock();
  }

  function pause() {
    cancelAnimationFrame(frame);
    frame = 0;
    setPlaying(false);
  }

  let loadToken = 0;

  async function loadDay(current: TripManifest, selected: string, token: number) {
    const day = dayIndex(current, selected);
    const loaded: LoadedTrips[] = [];
    setPendingModes(current.modes.length);
    await Promise.all(
      current.modes.map(async (dataset) => {
        try {
          const schedule = await loadTripSchedule(dataset);
          // Let a frame render between modes; building a busy day takes a moment.
          await nextFrame();
          if (token !== loadToken) return;
          loaded.push({ dataset, trips: schedule.buildDay(day) });
          setTrips([...loaded]);
        } catch (error) {
          if (token === loadToken) console.error(`Failed to load ${dataset.name} trips`, error);
        } finally {
          if (token === loadToken) setPendingModes((count) => count - 1);
        }
      }),
    );
  }

  /** Selects a service date (YYYY-MM-DD), or null to leave the timeline. */
  function selectDate(next: string | null) {
    const previous = date();
    if (next === previous) return;
    const token = ++loadToken;
    setTrips([]);
    setDate(next);
    const current = manifest();
    if (next === null || !current) {
      pause();
      setPendingModes(0);
      return;
    }
    if (previous === null) setTime(DEFAULT_START_SECONDS);
    void loadDay(current, next, token);
    // Signal writes above are not readable until the next flush, so start the clock
    // directly rather than through play()'s end-of-day check.
    startClock();
  }

  return {
    manifest,
    setManifest,
    date,
    selectDate,
    time,
    seek: (seconds: number) => setTime(Math.min(Math.max(seconds, 0), end())),
    end,
    playing,
    togglePlaying: () => (playing() ? pause() : play()),
    pause,
    speed,
    setSpeed,
    trailLength,
    trips,
    pendingModes,
  };
}

export type Playback = ReturnType<typeof createPlayback>;
