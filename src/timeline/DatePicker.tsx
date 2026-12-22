import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { TripManifest } from "../map/trips";
import { formatDate, formatMonth, formatShortDate, isoDate, todayIso } from "./format";

export type DatePickerProps = {
  manifest: TripManifest | null;
  /** True when the timetable manifest failed to load. */
  unavailable: boolean;
  /** Selected YYYY-MM-DD date, or null when showing static routes. */
  value: string | null;
  onChange: (date: string | null) => void;
};

type DayCell = { key: string; iso: string | null; day: number; trips: number };

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

const monthOf = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) - 1 });
const monthKey = ({ year, month }: { year: number; month: number }) => year * 12 + month;

export default function DatePicker(props: DatePickerProps) {
  let root!: HTMLDivElement;
  const [open, setOpen] = createSignal(false);
  const [view, setView] = createSignal({ year: 2026, month: 0 });

  const tripsByDate = createMemo(() => {
    const trips = new Map<string, number>();
    const manifest = props.manifest;
    if (!manifest) return trips;
    const first = Date.parse(manifest.minDate);
    for (let day = 0; day < manifest.days; day++) {
      const iso = new Date(first + day * 864e5).toISOString().slice(0, 10);
      trips.set(iso, manifest.modes.reduce((sum, mode) => sum + (mode.tripsPerDay[day] ?? 0), 0));
    }
    return trips;
  });

  const cells = createMemo(() => {
    const { year, month } = view();
    const leading = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
    const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const result: DayCell[] = [];
    for (let i = 0; i < leading; i++) result.push({ key: `blank-${i}`, iso: null, day: 0, trips: 0 });
    for (let day = 1; day <= length; day++) {
      const iso = isoDate(year, month, day);
      result.push({ key: iso, iso, day, trips: tripsByDate().get(iso) ?? 0 });
    }
    return result;
  });

  const canGoBack = createMemo(
    () => !!props.manifest && monthKey(view()) > monthKey(monthOf(props.manifest.minDate)),
  );
  const canGoForward = createMemo(
    () => !!props.manifest && monthKey(view()) < monthKey(monthOf(props.manifest.maxDate)),
  );

  const toggle = () => {
    const manifest = props.manifest;
    if (!manifest) return;
    if (!open()) {
      const today = todayIso();
      const initial =
        props.value ??
        (today >= manifest.minDate && today <= manifest.maxDate ? today : manifest.minDate);
      setView(monthOf(initial));
    }
    setOpen(!open());
  };

  const shiftMonth = (delta: number) => {
    const { year, month } = view();
    const key = year * 12 + month + delta;
    setView({ year: Math.floor(key / 12), month: key % 12 });
  };

  const choose = (iso: string) => {
    props.onChange(iso);
    setOpen(false);
  };

  onSettled(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (open() && !root.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  });

  return (
    <div ref={root} class="date-picker">
      <div class={["glass", "date-picker-bar", { active: !!props.value }]}>
        <button
          type="button"
          class="date-picker-toggle"
          disabled={!props.manifest}
          aria-haspopup="dialog"
          aria-expanded={open() ? "true" : "false"}
          onClick={toggle}
        >
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
            <path d="M3.5 10h17M8 3v4M16 3v4" />
          </svg>
          <span class="date-picker-label">
            <span class="date-picker-caption">
              {props.value ? "Timetable" : props.unavailable ? "Timetable unavailable" : "Play a timetable"}
            </span>
            <span class="date-picker-value">
              {props.value
                ? formatDate(props.value)
                : props.manifest
                  ? "Pick a date"
                  : props.unavailable
                    ? "Run npm run build:trips"
                    : "Loading…"}
            </span>
          </span>
        </button>
        <Show when={props.value}>
          <button
            type="button"
            class="icon-button"
            title="Clear date and show static routes"
            aria-label="Clear date"
            onClick={() => props.onChange(null)}
          >
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </Show>
      </div>

      <Show when={open() && props.manifest}>
        {(manifest) => (
          <div class="glass date-picker-popover" role="dialog" aria-label="Choose a timetable date">
            <div class="date-picker-header">
              <button
                type="button"
                class="icon-button"
                aria-label="Previous month"
                disabled={!canGoBack()}
                onClick={() => shiftMonth(-1)}
              >
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
              </button>
              <span class="date-picker-month">{formatMonth(view().year, view().month)}</span>
              <button
                type="button"
                class="icon-button"
                aria-label="Next month"
                disabled={!canGoForward()}
                onClick={() => shiftMonth(1)}
              >
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
            <div class="date-picker-range">
              Available {formatShortDate(manifest().minDate)} – {formatShortDate(manifest().maxDate)}
            </div>
            <div class="date-picker-grid" role="grid">
              <For each={WEEKDAYS}>{(weekday) => <span class="date-picker-weekday">{weekday}</span>}</For>
              <For each={cells()}>
                {(cell) =>
                  cell.iso === null ? (
                    <span />
                  ) : (
                    <button
                      type="button"
                      class={[
                        "date-picker-day",
                        { selected: cell.iso === props.value, today: cell.iso === todayIso() },
                      ]}
                      disabled={cell.iso < manifest().minDate || cell.iso > manifest().maxDate || cell.trips === 0}
                      title={`${cell.trips.toLocaleString("en-AU")} trips`}
                      onClick={() => choose(cell.iso!)}
                    >
                      {cell.day}
                    </button>
                  )
                }
              </For>
            </div>
            <div class="date-picker-footer">
              <span class="date-picker-hint">
                {props.value ? `Selected ${formatShortDate(props.value)}` : "No date selected"}
              </span>
              <button
                type="button"
                class="text-button"
                disabled={!props.value}
                onClick={() => {
                  props.onChange(null);
                  setOpen(false);
                }}
              >
                Clear
              </button>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
