import { createSignal } from "solid-js";

export type QualityTier = "high" | "medium" | "low";

export type QualitySettings = {
  tier: QualityTier;
  /**
   * Pixel ratio of the shared MapLibre + deck.gl canvas (`map.setPixelRatio`):
   * null = native devicePixelRatio, a number = fixed pixel ratio.
   */
  pixelRatio: number | null;
  /** TripsLayer `capRounded` and `jointRounded`. */
  rounded: boolean;
};

/** Rolling window the median frame interval is computed over. */
const WINDOW_MS = 1500;
/** Ignore gaps longer than this: tab switches, debugger pauses, long stalls. */
const MAX_GAP_MS = 500;
/** Don't evaluate for this long after playback starts or a tier changes. */
const WARMUP_MS = 600;
const MEDIUM_ABOVE_MS = 34; // ~<29 fps
const LOW_ABOVE_MS = 40; // ~<25 fps
const STEP_DOWN_HOLD_MS = 1500;
const STEP_UP_BELOW_MS = 20; // ~>50 fps
const STEP_UP_HOLD_MS = 4000;
const STEP_UP_COOLDOWN_MS = 15000;
/** Each tier may be stepped back up into at most once, so quality never ping-pongs. */
const MAX_STEP_UPS_PER_TIER = 1;

const ORDER: QualityTier[] = ["high", "medium", "low"];

export function settingsForTier(tier: QualityTier): QualitySettings {
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  switch (tier) {
    case "high":
      return { tier, pixelRatio: null, rounded: true };
    case "medium":
      return { tier, pixelRatio: dpr > 1.5 ? 1.5 : null, rounded: false };
    case "low":
      return { tier, pixelRatio: dpr > 1 ? 1 : null, rounded: false };
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Adaptive quality: starts at "high" and, only while timeline playback is running and
 * loaded, steps down when the rolling median frame interval stays slow. Steps back up
 * only after a sustained fast stretch, with a cooldown and a per-tier limit.
 */
export function createQuality() {
  const [tier, setTier] = createSignal<QualityTier>("high");
  const settings = () => settingsForTier(tier());

  let frame = 0;
  let active = false;
  let lastFrame = 0;
  let warmupUntil = 0;
  let samples: { at: number; interval: number }[] = [];
  let slowSince: number | null = null;
  let fastSince: number | null = null;
  let lastStepUpAt = -Infinity;
  const stepUpsInto: Record<QualityTier, number> = { high: 0, medium: 0, low: 0 };

  function resetWindow(now: number) {
    samples = [];
    slowSince = null;
    fastSince = null;
    warmupUntil = now + WARMUP_MS;
    lastFrame = now;
  }

  function changeTier(next: QualityTier, now: number) {
    setTier(next);
    resetWindow(now);
  }

  function evaluate(now: number) {
    if (now < warmupUntil) return;
    while (samples.length && now - samples[0].at > WINDOW_MS) samples.shift();
    // Need a reasonably full window before trusting the median.
    if (samples.length < 5) return;
    const m = median(samples.map((s) => s.interval));
    const current = tier();
    const index = ORDER.indexOf(current);

    const downThreshold = current === "high" ? MEDIUM_ABOVE_MS : LOW_ABOVE_MS;
    if (index < ORDER.length - 1 && m > downThreshold) {
      slowSince ??= now;
      if (now - slowSince >= STEP_DOWN_HOLD_MS) {
        changeTier(ORDER[index + 1], now);
        return;
      }
    } else {
      slowSince = null;
    }

    if (index > 0 && m < STEP_UP_BELOW_MS) {
      fastSince ??= now;
      const target = ORDER[index - 1];
      if (
        now - fastSince >= STEP_UP_HOLD_MS &&
        now - lastStepUpAt >= STEP_UP_COOLDOWN_MS &&
        stepUpsInto[target] < MAX_STEP_UPS_PER_TIER
      ) {
        stepUpsInto[target]++;
        lastStepUpAt = now;
        changeTier(target, now);
      }
    } else {
      fastSince = null;
    }
  }

  const tick = (now: number) => {
    if (!active) return;
    const interval = now - lastFrame;
    lastFrame = now;
    if (interval > MAX_GAP_MS) {
      // Treat as a pause: drop history and warm up again.
      resetWindow(now);
    } else if (interval > 0) {
      samples.push({ at: now, interval });
      evaluate(now);
    }
    frame = requestAnimationFrame(tick);
  };

  /** Measure only while timeline playback is actively playing and trips are loaded. */
  function setActive(next: boolean) {
    if (next === active) return;
    active = next;
    cancelAnimationFrame(frame);
    frame = 0;
    if (active) {
      resetWindow(performance.now());
      frame = requestAnimationFrame(tick);
    }
  }

  return { tier, settings, setActive };
}

export type Quality = ReturnType<typeof createQuality>;
