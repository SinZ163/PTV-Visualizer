import { createMemo, For, Show } from "solid-js";
import { dayOffset, formatClock, formatHour, formatServiceTime } from "./format";
import { PLAYBACK_SPEEDS } from "./playback";
import type { QualityTier } from "./quality";

export type TimelineBarProps = {
  /** Seconds after the service day's midnight. */
  time: number;
  /** Slider end in seconds; past 86400 when trips run after midnight. */
  end: number;
  playing: boolean;
  speed: number;
  /** Modes whose trips are still loading for the selected date. */
  pendingModes: number;
  /** Adaptive rendering quality; the badge only shows below "high". */
  quality: QualityTier;
  onTogglePlaying: () => void;
  onSeek: (seconds: number) => void;
  onSpeedChange: (speed: number) => void;
  onExit: () => void;
};

const TICK_HOURS = 3;

export default function TimelineBar(props: TimelineBarProps) {
  const ticks = createMemo(() => {
    const hours = Math.floor(props.end / 3600);
    const result: { hour: number; percent: number }[] = [];
    for (let hour = 0; hour <= hours; hour += TICK_HOURS) {
      result.push({ hour, percent: ((hour * 3600) / props.end) * 100 });
    }
    return result;
  });

  return (
    <div class="glass timeline" role="toolbar" aria-label="Timetable playback">
      <button
        type="button"
        class="icon-button timeline-play"
        aria-label={props.playing ? "Pause" : "Play"}
        title={props.playing ? "Pause" : "Play"}
        onClick={() => props.onTogglePlaying()}
      >
        <Show
          when={props.playing}
          fallback={
            <svg class="icon filled" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 5.5v13l10.5-6.5z" />
            </svg>
          }
        >
          <svg class="icon filled" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6.5" y="5.5" width="4" height="13" rx="1" />
            <rect x="13.5" y="5.5" width="4" height="13" rx="1" />
          </svg>
        </Show>
      </button>

      <div class="timeline-clock" title={`Service time ${formatServiceTime(props.time)}`}>
        <span class="timeline-time">{formatClock(props.time)}</span>
        <Show when={dayOffset(props.time) > 0}>
          <span class="timeline-day-offset">+{dayOffset(props.time)}d</span>
        </Show>
      </div>

      <div class="timeline-track">
        <input
          type="range"
          class="timeline-slider"
          min="0"
          max={props.end}
          step="1"
          value={props.time}
          aria-label="Time of day"
          aria-valuetext={formatServiceTime(props.time)}
          style={{ "--progress": `${(props.time / props.end) * 100}%` }}
          onInput={(event) => props.onSeek(Number(event.currentTarget.value))}
        />
        <div class="timeline-ticks" aria-hidden="true">
          <For each={ticks()}>
            {(tick) => (
              <span
                class={["timeline-tick", { "next-day": tick.hour >= 24 }]}
                style={{ left: `${tick.percent}%` }}
              >
                {formatHour(tick.hour)}
              </span>
            )}
          </For>
        </div>
      </div>

      <label class="timeline-speed" title="Playback speed">
        <span class="visually-hidden">Playback speed</span>
        <select onChange={(event) => props.onSpeedChange(Number(event.currentTarget.value))}>
          <For each={PLAYBACK_SPEEDS}>
            {(speed) => (
              <option value={String(speed)} selected={speed === props.speed}>
                {speed}×
              </option>
            )}
          </For>
        </select>
      </label>

      <Show when={props.quality !== "high"}>
        <span
          class="timeline-quality"
          title={
            props.quality === "low"
              ? "Low quality: playback was slow, so rendering resolution and rounded ends were reduced"
              : "Medium quality: playback was slow, so rendering resolution and rounded ends were reduced"
          }
        >
          {props.quality === "low" ? "Low" : "Med"}
        </span>
      </Show>

      <Show when={props.pendingModes > 0}>
        <div class="timeline-loading" role="status">
          <span class="spinner" aria-hidden="true" />
          <span>
            Loading {props.pendingModes} mode{props.pendingModes === 1 ? "" : "s"}
          </span>
        </div>
      </Show>

      <button
        type="button"
        class="icon-button"
        aria-label="Exit timeline"
        title="Exit timeline and show static routes"
        onClick={() => props.onExit()}
      >
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
