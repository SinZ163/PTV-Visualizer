import { createSignal, onSettled, Show } from "solid-js";
import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { PickingInfo } from "@deck.gl/core";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { DEFAULT_STYLE } from "./styles";
import { createLayers, stopLayerId, type LoadedDataset } from "./layers";
import { fetchStopManifest, fetchStops, type Stop, type StopDataset } from "./stops";

setWorkerUrl(maplibreWorkerUrl);

const MELBOURNE_CBD: [number, number] = [144.9631, -37.8136];
const DEFAULT_ZOOM = 11.5;

type HoveredStop = {
  x: number;
  y: number;
  stop: Stop;
  dataset: StopDataset;
};

export default function MapView() {
  let container!: HTMLDivElement;
  const [hovered, setHovered] = createSignal<HoveredStop | null>(null);

  onSettled(() => {
    const map = new MapLibreMap({
      container,
      style: DEFAULT_STYLE,
      center: MELBOURNE_CBD,
      zoom: DEFAULT_ZOOM,
    });
    map.addControl(new NavigationControl(), "top-right");

    const loaded = new Map<string, LoadedDataset>();
    const datasetsByLayerId = new Map<string, StopDataset>();

    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [],
      onHover: (info: PickingInfo<Stop>) => {
        const dataset = info.layer ? datasetsByLayerId.get(info.layer.id) : undefined;
        setHovered(
          info.object && dataset ? { x: info.x, y: info.y, stop: info.object, dataset } : null,
        );
      },
    });
    map.addControl(overlay);

    const abort = new AbortController();

    async function loadStops() {
      const datasets = await fetchStopManifest(abort.signal);
      await Promise.all(
        datasets.map(async (dataset) => {
          const stops = await fetchStops(dataset, abort.signal);
          loaded.set(dataset.id, { dataset, stops });
          datasetsByLayerId.set(stopLayerId(dataset), dataset);
          overlay.setProps({ layers: createLayers(loaded.values()) });
        }),
      );
    }

    loadStops().catch((error: unknown) => {
      if (!abort.signal.aborted) console.error("Failed to load stops", error);
    });

    return () => {
      abort.abort();
      map.removeControl(overlay);
      map.remove();
    };
  });

  return (
    <div class="map-view">
      <div ref={container} class="map" />
      <Show when={hovered()}>
        {(hover) => (
          <div
            class="map-tooltip"
            style={{ transform: `translate(${hover().x + 12}px, ${hover().y + 12}px)` }}
          >
            <div class="map-tooltip-name">{hover().stop[1]}</div>
            <div class="map-tooltip-mode">{hover().dataset.name}</div>
          </div>
        )}
      </Show>
    </div>
  );
}
