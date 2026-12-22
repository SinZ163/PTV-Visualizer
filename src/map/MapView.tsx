import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { PickingInfo } from "@deck.gl/core";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { DEFAULT_STYLE } from "./styles";
import {
  createLayers,
  stopLayerId,
  type LoadedShapes,
  type LoadedStops,
  type LoadedTrips,
} from "./layers";
import { fetchShapeManifest, fetchShapes } from "./shapes";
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

type Timeline = {
  trips: LoadedTrips[];
  currentTime: number;
  trailLength: number;
  rounded: boolean;
};

export type MapViewProps = {
  /** Trips for the selected date, or null to show static route shapes and stops. */
  trips: LoadedTrips[] | null;
  /** Seconds after the selected service day's midnight. */
  currentTime: number;
  /** Simulated seconds covered by each vehicle's trail. */
  trailLength: number;
  /** Rounded trip caps and joints (adaptive quality turns these off). */
  rounded: boolean;
  /** Pixel ratio of the shared MapLibre + deck.gl canvas; null = native devicePixelRatio. */
  pixelRatio: number | null;
  /** Mode (dataset) ids hidden from the layers menu. */
  hiddenModes: ReadonlySet<string>;
};

export default function MapView(props: MapViewProps) {
  let container!: HTMLDivElement;
  const [hovered, setHovered] = createSignal<HoveredStop | null>(null);
  let timeline: Timeline | null = null;
  let updateLayers = () => {};
  let hiddenModes: ReadonlySet<string> = new Set();

  createEffect(
    () => {
      // Read the `trips` prop once: its getter builds a memo on every read.
      const trips = props.trips;
      return trips
        ? {
            trips,
            currentTime: props.currentTime,
            trailLength: props.trailLength,
            rounded: props.rounded,
          }
        : null;
    },
    (next) => {
      timeline = next;
      // Stops (and their tooltips) are hidden in timeline mode.
      if (next) setHovered(null);
      updateLayers();
    },
  );

  createEffect(
    () => props.hiddenModes,
    (next) => {
      hiddenModes = next;
      // A hovered or tapped stop whose mode is now hidden loses its tooltip.
      setHovered((current) => (current && next.has(current.dataset.id) ? null : current));
      updateLayers();
    },
  );

  let applyPixelRatio = (_value: number | null) => {};
  createEffect(
    () => props.pixelRatio,
    (value) => applyPixelRatio(value),
  );

  onSettled(() => {
    const map = new MapLibreMap({
      container,
      style: DEFAULT_STYLE,
      center: MELBOURNE_CBD,
      zoom: DEFAULT_ZOOM,
    });
    map.addControl(new NavigationControl(), "top-right");

    const loadedShapes = new Map<string, LoadedShapes>();
    const loadedStops = new Map<string, LoadedStops>();
    const datasetsByLayerId = new Map<string, StopDataset>();

    // Interleaved: deck.gl draws into MapLibre's canvas, so there is one WebGL canvas
    // for the compositor, and the map's pixel ratio scales the basemap and trips alike.
    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [],
      onHover: (info: PickingInfo<Stop>) => {
        // Touch never shows tooltips from hover: lifting a finger after a drag (or a
        // tap) fires a synthetic hover under the finger. Touch tooltips come from taps
        // (onClick) only.
        if (touchInput || moving) return;
        const dataset = info.layer ? datasetsByLayerId.get(info.layer.id) : undefined;
        setHovered(
          info.object && dataset ? { x: info.x, y: info.y, stop: info.object, dataset } : null,
        );
      },
      onClick: (info: PickingInfo<Stop>) => {
        const dataset = info.layer ? datasetsByLayerId.get(info.layer.id) : undefined;
        if (info.object && dataset) {
          // Tapping a stop shows its tooltip on touch; with a mouse, hover already does.
          if (touchInput) {
            setHovered({ x: info.x, y: info.y, stop: info.object, dataset });
          }
          return;
        }
        // Tapping or clicking empty map space dismisses the tooltip.
        setHovered(null);
      },
    });
    map.addControl(overlay);

    let appliedPixelRatio = props.pixelRatio;
    const applyRatio = (value: number | null) => {
      // setPixelRatio(null) clears the override and returns to devicePixelRatio.
      (map.setPixelRatio as (pixelRatio: number | null) => void)(value);
    };
    if (appliedPixelRatio !== null) applyRatio(appliedPixelRatio);
    applyPixelRatio = (value) => {
      if (value === appliedPixelRatio) return;
      appliedPixelRatio = value;
      applyRatio(value);
    };

    // The tooltip is placed at screen coordinates, so any map movement (pan, zoom,
    // rotate, pitch, including inertia) would leave it stranded: clear it on movestart.
    let moving = false;
    const onMoveStart = () => {
      moving = true;
      setHovered(null);
    };
    const onMoveEnd = () => {
      moving = false;
    };
    map.on("movestart", onMoveStart);
    map.on("moveend", onMoveEnd);
    // Track the last pointer type so hover events can tell touch from mouse.
    let touchInput = matchMedia("(hover: none)").matches;
    const onPointerType = (event: PointerEvent) => {
      if (event.pointerType) touchInput = event.pointerType !== "mouse";
    };
    // Mouse leaving the map clears the tooltip; touch pointers also "leave" as the
    // finger lifts, which would hide a just-tapped tooltip, so only mouse counts.
    const canvas = map.getCanvas();
    const onPointerLeave = (event: PointerEvent) => {
      if (event.pointerType === "mouse") setHovered(null);
    };
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("pointerdown", onPointerType, true);
    canvas.addEventListener("pointermove", onPointerType, true);

    const abort = new AbortController();

    updateLayers = () => {
      overlay.setProps({
        layers: createLayers({
          shapes: loadedShapes.values(),
          stops: loadedStops.values(),
          timeline,
          hiddenModes,
        }),
      });
    };
    updateLayers();

    async function loadStops() {
      const datasets = await fetchStopManifest(abort.signal);
      await Promise.all(
        datasets.map(async (dataset) => {
          const stops = await fetchStops(dataset, abort.signal);
          loadedStops.set(dataset.id, { dataset, stops });
          datasetsByLayerId.set(stopLayerId(dataset), dataset);
          updateLayers();
        }),
      );
    }

    async function loadShapes() {
      const datasets = await fetchShapeManifest(abort.signal);
      await Promise.all(
        datasets.map(async (dataset) => {
          const collection = await fetchShapes(dataset, abort.signal);
          loadedShapes.set(dataset.id, { dataset, collection });
          updateLayers();
        }),
      );
    }

    for (const [name, load] of [
      ["stops", loadStops],
      ["shapes", loadShapes],
    ] as const) {
      load().catch((error: unknown) => {
        if (!abort.signal.aborted) console.error(`Failed to load ${name}`, error);
      });
    }

    return () => {
      updateLayers = () => {};
      abort.abort();
      applyPixelRatio = () => {};
      map.off("movestart", onMoveStart);
      map.off("moveend", onMoveEnd);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("pointerdown", onPointerType, true);
      canvas.removeEventListener("pointermove", onPointerType, true);
      map.removeControl(overlay);
      map.remove();
    };
  });

  return (
    <div class="map-view">
      <div ref={container} class="map" />
      <Show when={!props.trips && hovered()}>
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
