import type { Color, Layer } from "@deck.gl/core";
import { TripsLayer } from "@deck.gl/geo-layers";
import { IconLayer, PathLayer } from "@deck.gl/layers";
import { getModeStyle } from "./modes";
import type { Shape, ShapeCollection, ShapeDataset } from "./shapes";
import { STOP_ICON, STOP_ICON_ATLAS, STOP_ICON_MAPPING } from "./stopIcon";
import type { Stop, StopDataset } from "./stops";
import {
  isBucketActive,
  mergeModeBuckets,
  sliceMergedBuckets,
  type DayTripBuckets,
  type TripBucket,
  type TripDataset,
} from "./trips";

export type LoadedStops = {
  dataset: StopDataset;
  stops: Stop[];
};

export type LoadedShapes = {
  dataset: ShapeDataset;
  collection: ShapeCollection;
};

export type LoadedTrips = {
  dataset: TripDataset;
  /** Built once per selected date; keep the same references across frames. */
  trips: DayTripBuckets;
};

// Prevents z-fighting against MapLibre's shared depth buffer in interleaved mode
const INTERLEAVED_PARAMETERS = { depthCompare: "always" } as const;

export function stopLayerId(dataset: StopDataset): string {
  return `stops-${dataset.id}`;
}

function hexToColor(hex: string, alpha = 255): Color {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, alpha];
}

function byDrawOrder<T extends { dataset: { id: string } }>(items: Iterable<T>): T[] {
  return [...items].sort(
    (a, b) => getModeStyle(a.dataset.id).drawOrder - getModeStyle(b.dataset.id).drawOrder,
  );
}

function createShapeLayer({ dataset, collection }: LoadedShapes): Layer {
  const { line } = getModeStyle(dataset.id);
  return new PathLayer<Shape>({
    id: `shapes-${dataset.id}`,
    data: collection.shapes,
    getPath: (shape) => shape.path,
    positionFormat: "XY",
    _pathType: "open",
    getColor: hexToColor(dataset.colour, line.alpha),
    getWidth: line.widthMeters,
    widthUnits: "meters",
    widthMinPixels: line.minPixels,
    widthMaxPixels: line.maxPixels,
    jointRounded: true,
    capRounded: true,
    parameters: INTERLEAVED_PARAMETERS,
  });
}

const tripColors = new Map<string, Color>();

function modeColor(dataset: TripDataset): Color {
  let color = tripColors.get(dataset.colour);
  if (!color) tripColors.set(dataset.colour, (color = hexToColor(dataset.colour)));
  return color;
}

/**
 * Pixel width clamps for the merged trip layers. Each mode used to clamp its own trail
 * width; one shared layer has one pair of clamps, so use the widest range any mode had
 * (the lowest minimum and the highest maximum). Metre widths stay per mode, per vertex.
 */
function sharedWidthClamps(modes: LoadedTrips[]): { minPixels: number; maxPixels: number } {
  const trips = modes.map(({ dataset }) => getModeStyle(dataset.id).trip);
  return {
    minPixels: Math.min(...trips.map((trip) => trip.minPixels)),
    maxPixels: Math.max(...trips.map((trip) => trip.maxPixels)),
  };
}

type SharedTrips = {
  /** Each merged mode's buckets, by identity, in draw order (hidden modes excluded). */
  sources: DayTripBuckets[];
  buckets: TripBucket[];
  clamps: { minPixels: number; maxPixels: number };
};
let sharedCache: SharedTrips | null = null;

/**
 * Merged results per enabled-mode combination, keyed by the merged modes' buckets (by
 * identity). Toggling a mode back on reuses its earlier merge instead of re-merging and
 * re-slicing, and deck.gl sees the same data references, so it keeps its GPU buffers.
 * Entries only reference the current day's buckets; a new day's buckets replace them.
 */
const sharedCacheBySelection = new Map<string, SharedTrips>();

function sameSources(a: DayTripBuckets[], b: DayTripBuckets[]): boolean {
  return a.length === b.length && a.every((source, i) => b[i] === source);
}

/**
 * The enabled loaded modes' trips merged into shared buckets and cut into 5-minute time
 * slices, modes in draw order within each slice. Rebuilt only when the set of merged mode
 * buckets changes (a mode finishes loading, a date is selected, or modes are shown or
 * hidden), never per frame, so the merged data references stay stable and deck.gl keeps
 * its GPU buffers. "loaded" is every loaded mode's buckets, used only to drop cached
 * merges from a previous day.
 */
function sharedTrips(trips: LoadedTrips[], loaded: DayTripBuckets[]): SharedTrips {
  const ordered = byDrawOrder(trips);
  const sources = ordered.map((mode) => mode.trips);
  if (sharedCache && sameSources(sharedCache.sources, sources)) {
    return sharedCache;
  }
  for (const [key, cached] of sharedCacheBySelection) {
    if (!cached.sources.every((source) => loaded.includes(source))) {
      sharedCacheBySelection.delete(key);
    }
  }
  const key = sources.map((source) => loaded.indexOf(source)).join(",");
  const cached = sharedCacheBySelection.get(key);
  if (cached && sameSources(cached.sources, sources)) {
    sharedCache = cached;
    return cached;
  }
  sharedCache = {
    sources,
    buckets: sliceMergedBuckets(
      mergeModeBuckets(
        ordered.map(({ dataset, trips }) => ({
          buckets: trips.buckets,
          color: modeColor(dataset) as [number, number, number, number],
          widthMeters: getModeStyle(dataset.id).trip.widthMeters,
        })),
      ),
    ),
    clamps: ordered.length
      ? sharedWidthClamps(ordered)
      : { minPixels: 1, maxPixels: 1 },
  };
  sharedCacheBySelection.set(key, sharedCache);
  return sharedCache;
}

/**
 * One TripsLayer per shared bucket. Buckets with nothing on screen stay in the layer
 * list with `visible: false` and frozen props: deck.gl skips drawing and updating
 * them but keeps their GPU buffers, so scrubbing back never re-uploads a bucket.
 */
function createTripLayer(
  bucket: TripBucket,
  { currentTime, trailLength, rounded }: TimelineFrame,
): Layer {
  const visible = isBucketActive(bucket, currentTime, trailLength);
  const { minPixels, maxPixels } = sharedCache!.clamps;
  // Per frame only currentTime (and trailLength on a speed change) differ; both are
  // uniforms, so deck.gl reuses the path, timestamp, colour and width buffers.
  return new TripsLayer({
    id: `trips-b${bucket.key}`,
    data: bucket.data,
    visible,
    positionFormat: "XY",
    _pathType: "open",
    widthUnits: "meters",
    widthMinPixels: minPixels,
    widthMaxPixels: maxPixels,
    jointRounded: rounded,
    capRounded: rounded,
    fadeTrail: true,
    trailLength: visible ? trailLength : 0,
    currentTime: visible ? currentTime : 0,
    parameters: INTERLEAVED_PARAMETERS,
  });
}

function createStopLayer({ dataset, stops }: LoadedStops): Layer {
  const { icon } = getModeStyle(dataset.id);
  return new IconLayer<Stop>({
    id: stopLayerId(dataset),
    data: stops,
    iconAtlas: STOP_ICON_ATLAS,
    iconMapping: STOP_ICON_MAPPING,
    getIcon: () => STOP_ICON,
    getPosition: (stop) => [stop[2], stop[3]],
    getColor: hexToColor(dataset.colour),
    getSize: icon.sizeMeters,
    sizeUnits: "meters",
    sizeMinPixels: icon.minPixels,
    sizeMaxPixels: icon.maxPixels,
    billboard: true,
    pickable: true,
    autoHighlight: true,
    highlightColor: [255, 255, 255, 255],
    parameters: INTERLEAVED_PARAMETERS,
  });
}

export type TimelineFrame = {
  /** Seconds after the selected service day's midnight. */
  currentTime: number;
  /** Simulated seconds of travel each vehicle's fading trail covers. */
  trailLength: number;
  /** Rounded caps and joints; turned off by adaptive quality on slower devices. */
  rounded: boolean;
};

export type LayerSources = {
  shapes: Iterable<LoadedShapes>;
  stops: Iterable<LoadedStops>;
  /** When set, the timeline is active and only the animated trips are drawn. */
  timeline: (TimelineFrame & { trips: Iterable<LoadedTrips> }) | null;
  /** Mode (dataset) ids hidden from the layers menu; undefined shows every mode. */
  hiddenModes?: ReadonlySet<string>;
};

/**
 * Timeline active: per-mode trips only. Otherwise static route shapes beneath all
 * stops. Each group is ordered by mode draw order.
 */
export function createLayers({ shapes, stops, timeline, hiddenModes }: LayerSources): Layer[] {
  const shown = <T extends { dataset: { id: string } }>(items: Iterable<T>): T[] =>
    [...items].filter((item) => !hiddenModes?.has(item.dataset.id));
  if (timeline) {
    const loaded = [...timeline.trips];
    const enabled = shown(loaded);
    // Every mode hidden: no trip layers at all (and nothing to merge).
    if (enabled.length === 0) return [];
    // One TripsLayer per shared bucket: every enabled mode's trips are merged into the
    // same buckets, so a frame issues a handful of trip draw calls, not dozens.
    const buckets = sharedTrips(
      enabled,
      loaded.map((mode) => mode.trips),
    ).buckets;
    return buckets.map((bucket) => createTripLayer(bucket, timeline));
  }
  return [...byDrawOrder(shown(shapes)).map(createShapeLayer), ...byDrawOrder(shown(stops)).map(createStopLayer)];
}
