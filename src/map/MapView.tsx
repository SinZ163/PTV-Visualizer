import { onSettled } from "solid-js";
import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { DEFAULT_STYLE } from "./styles";
import { createLayers } from "./layers";

setWorkerUrl(maplibreWorkerUrl);

const MELBOURNE_CBD: [number, number] = [144.9631, -37.8136];
const DEFAULT_ZOOM = 11.5;

export default function MapView() {
  let container!: HTMLDivElement;

  onSettled(() => {
    const map = new MapLibreMap({
      container,
      style: DEFAULT_STYLE,
      center: MELBOURNE_CBD,
      zoom: DEFAULT_ZOOM,
    });
    map.addControl(new NavigationControl(), "top-right");

    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: createLayers(),
    });
    map.addControl(overlay);

    return () => {
      map.removeControl(overlay);
      map.remove();
    };
  });

  return <div ref={container} class="map" />;
}
