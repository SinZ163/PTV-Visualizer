import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import MapView from "./map/MapView";
import { fetchStopManifest } from "./map/stops";
import { fetchTripManifest } from "./map/trips";
import ModeMenu, { type ModeOption } from "./ModeMenu";
import DatePicker from "./timeline/DatePicker";
import { createPlayback } from "./timeline/playback";
import { createQuality } from "./timeline/quality";
import TimelineBar from "./timeline/TimelineBar";

export default function App() {
  const playback = createPlayback();
  const quality = createQuality();
  const [manifestFailed, setManifestFailed] = createSignal(false);
  // Layers menu: every mode starts visible.
  const [stopModes, setStopModes] = createSignal<ModeOption[]>([]);
  const [hiddenModes, setHiddenModes] = createSignal<ReadonlySet<string>>(new Set());
  // The trip manifest lists the modes; until (or unless) it loads, use the stops index.
  const modeOptions = createMemo<ModeOption[]>(() => {
    const modes = playback.manifest()?.modes ?? stopModes();
    return modes
      .map(({ id, name, colour }) => ({ id, name, colour }))
      .sort((a, b) => Number(a.id) - Number(b.id));
  });
  const toggleMode = (id: string) =>
    setHiddenModes((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // Adaptive quality only measures while playback is running and all modes are loaded.
  createEffect(
    () => playback.playing() && playback.pendingModes() === 0 && playback.date() !== null,
    (active) => quality.setActive(active),
  );

  onSettled(() => {
    const abort = new AbortController();
    fetchStopManifest(abort.signal)
      .then((datasets) => setStopModes(datasets.map(({ id, name, colour }) => ({ id, name, colour }))))
      .catch(() => {});
    fetchTripManifest(abort.signal)
      .then((manifest) => playback.setManifest(manifest))
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        console.error("Failed to load trip manifest", error);
        setManifestFailed(true);
      });
    return () => {
      abort.abort();
      playback.pause();
    };
  });

  return (
    <div class="app">
      <MapView
        trips={playback.date() ? playback.trips() : null}
        currentTime={playback.time()}
        trailLength={playback.trailLength()}
        rounded={quality.settings().rounded}
        pixelRatio={quality.settings().pixelRatio}
        hiddenModes={hiddenModes()}
      />
      <div class="top-bar">
        <DatePicker
          manifest={playback.manifest()}
          unavailable={manifestFailed()}
          value={playback.date()}
          onChange={playback.selectDate}
        />
        <Show when={playback.date()}>
          <TimelineBar
            time={playback.time()}
            end={playback.end()}
            playing={playback.playing()}
            speed={playback.speed()}
            pendingModes={playback.pendingModes()}
            quality={quality.tier()}
            onTogglePlaying={playback.togglePlaying}
            onSeek={playback.seek}
            onSpeedChange={playback.setSpeed}
            onExit={() => playback.selectDate(null)}
          />
        </Show>
      </div>
      <ModeMenu
        modes={modeOptions()}
        hidden={hiddenModes()}
        onToggle={toggleMode}
        onShowAll={() => setHiddenModes(new Set<string>())}
        onHideAll={() => setHiddenModes(new Set(modeOptions().map((mode) => mode.id)))}
      />
    </div>
  );
}
