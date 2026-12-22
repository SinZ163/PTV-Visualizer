import { fetchBinary, fetchDataManifest, fetchJson, resolveSibling } from "./data";

/** Per-mode summary from public/data/trips/manifest.json (see scripts/build-trips.mjs). */
export type TripDataset = {
  id: string;
  name: string;
  colour: string;
  file: string;
  bytes: number;
  gzipBytes: number;
  services: number;
  trips: number;
  shapes: number;
  patterns: number;
  templates: number;
  vertices: number;
  /** Indexed by day number from {@link TripManifest.minDate}. */
  tripsPerDay: number[];
  /** Latest trip arrival per day, in seconds after that service day's midnight. */
  endPerDay: number[];
  verticesPerDay: number[];
};

export type TripManifest = {
  version: number;
  /** First and last service dates, as YYYY-MM-DD. */
  minDate: string;
  maxDate: string;
  days: number;
  modes: TripDataset[];
};

/**
 * Binary attribute data for a TripsLayer: one open path per trip. Merged buckets from
 * several modes also carry per-vertex `getColor` (RGBA) and `getWidth` (metres), since
 * those differ by mode; single-mode buckets leave them to constant layer props.
 */
export type DayTrips = {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPath: { value: Float64Array; size: 2 };
    getTimestamps: { value: Float32Array; size: 1 };
    getColor?: { value: Uint8Array; size: 4 };
    getWidth?: { value: Float32Array; size: 1 };
  };
};

/**
 * A day's trips of one duration tier that start within the same slot (or all of a small
 * mode's trips). Short trips get short slots, so a bucket empties soon after its trips
 * finish instead of being held open by a much longer trip that started alongside them.
 */
export type TripBucket = {
  /**
   * Duration tier and start slot relative to the service day's midnight (negative for the
   * previous night): `s30-<slot>` (trips up to 30 min, 30-min slots), `s90-<slot>` (30-90 min,
   * 90-min slots) or `l-<slot>` (over 90 min, 3-hour slots); or "all".
   */
  key: string;
  /** Earliest first arrival and latest last arrival of the bucket's trips. */
  minStartSec: number;
  maxEndSec: number;
  /** Built once per date; keep the same reference so deck.gl keeps its GPU buffers. */
  data: DayTrips;
  /**
   * Merged buckets only: for each trip, the index of its mode in the merge input (draw
   * order), so time slices can restore draw order.
   */
  tripModes?: Uint8Array;
};

export type DayTripBuckets = {
  trips: number;
  vertices: number;
  buckets: TripBucket[];
};

export const SECONDS_PER_DAY = 86400;

/**
 * Duration tiers: [longest trip duration in the tier, start-slot length], in seconds. Trips
 * longer than every tier go to the last tier.
 */
const DURATION_TIERS: readonly (readonly [maxDuration: number, slotSeconds: number, prefix: string])[] = [
  [30 * 60, 30 * 60, "s30"],
  [90 * 60, 90 * 60, "s90"],
  [Infinity, 3 * 3600, "l"],
];
/** Modes with fewer vertices than this on a day stay in one bucket. */
const SINGLE_BUCKET_MAX_VERTICES = 50_000;

const MAGIC = 0x50545654;
const VERSION = 1;
const COORD_FACTOR = 1e5;

/** Path of the trips index, remembered so {@link loadTripSchedule} resolves files next to it. */
let indexPath: Promise<string> | undefined;

function tripsIndexPath(): Promise<string> {
  indexPath ??= fetchDataManifest().then((manifest) => manifest.trips);
  return indexPath;
}

export async function fetchTripManifest(signal?: AbortSignal): Promise<TripManifest> {
  return fetchJson(await tripsIndexPath(), signal);
}

/** Day number of a YYYY-MM-DD date relative to the manifest's first date. */
export function dayIndex(manifest: TripManifest, date: string): number {
  return Math.round((Date.parse(date) - Date.parse(manifest.minDate)) / 864e5);
}

class Reader {
  private offset = 0;
  constructor(private readonly buffer: ArrayBuffer) {}

  take<T extends Uint8Array | Uint16Array | Uint32Array | Int32Array>(
    Type: { new (buffer: ArrayBuffer, offset: number, length: number): T; BYTES_PER_ELEMENT: number },
    length: number,
  ): T {
    const view = new Type(this.buffer, this.offset, length);
    this.offset += Math.ceil((length * Type.BYTES_PER_ELEMENT) / 4) * 4;
    return view;
  }
}

/**
 * One mode's decoded schedule. Pattern positions and template timestamps are expanded
 * lazily and cached, so building another day only re-copies them per trip.
 */
export class TripSchedule {
  private readonly days: number;
  private readonly bitsetBytes: number;
  private readonly active: Uint8Array;
  private readonly patternVertexStart: Uint32Array;
  private readonly patternCoords: Int32Array;
  private readonly patternStopStart: Uint32Array;
  private readonly patternStopVertex: Uint32Array;
  private readonly templatePattern: Uint32Array;
  private readonly templateStopStart: Uint32Array;
  private readonly templateTravel: Uint16Array;
  private readonly templateDwell: Uint16Array;
  private readonly templateDuration: Uint32Array;
  private readonly serviceTripStart: Uint32Array;
  private readonly tripTemplate: Uint32Array;
  private readonly tripStart: Uint32Array;
  private readonly services: number;

  private readonly positions: (Float64Array | undefined)[];
  private readonly lengths: (Float64Array | undefined)[];
  private readonly timestamps: (Float32Array | undefined)[];

  constructor(buffer: ArrayBuffer) {
    const reader = new Reader(buffer);
    const [magic, version, days, services, patterns, vertices, patternStops, templates, templateStops, trips, bitsetBytes] =
      reader.take(Uint32Array, 12);
    if (magic !== MAGIC || version !== VERSION) throw new Error("Unsupported trip data file");
    this.days = days;
    this.services = services;
    this.bitsetBytes = bitsetBytes;
    this.active = reader.take(Uint8Array, days * bitsetBytes);
    this.patternVertexStart = reader.take(Uint32Array, patterns + 1);
    this.patternCoords = reader.take(Int32Array, vertices * 2);
    this.patternStopStart = reader.take(Uint32Array, patterns + 1);
    this.patternStopVertex = reader.take(Uint32Array, patternStops);
    this.templatePattern = reader.take(Uint32Array, templates);
    this.templateTravel = reader.take(Uint16Array, templateStops);
    this.templateDwell = reader.take(Uint16Array, templateStops);
    this.serviceTripStart = reader.take(Uint32Array, services + 1);
    this.tripTemplate = reader.take(Uint32Array, trips);
    this.tripStart = reader.take(Uint32Array, trips);

    this.templateStopStart = new Uint32Array(templates + 1);
    this.templateDuration = new Uint32Array(templates);
    for (let t = 0; t < templates; t++) {
      const p = this.templatePattern[t];
      const stops = this.patternStopStart[p + 1] - this.patternStopStart[p];
      const first = this.templateStopStart[t];
      this.templateStopStart[t + 1] = first + stops;
      let duration = 0;
      for (let k = 0; k < stops; k++) {
        duration += this.templateTravel[first + k] + (k < stops - 1 ? this.templateDwell[first + k] : 0);
      }
      this.templateDuration[t] = duration;
    }

    this.positions = new Array(patterns);
    this.lengths = new Array(patterns);
    this.timestamps = new Array(templates);
  }

  private vertexCount(pattern: number): number {
    return this.patternVertexStart[pattern + 1] - this.patternVertexStart[pattern];
  }

  /** Flat [lon, lat, ...] degrees for a pattern, decoded from delta-coded grid units. */
  private patternPositions(pattern: number): Float64Array {
    let positions = this.positions[pattern];
    if (positions) return positions;
    const start = this.patternVertexStart[pattern];
    const count = this.vertexCount(pattern);
    positions = new Float64Array(count * 2);
    const lengths = new Float64Array(count);
    let x = 0;
    let y = 0;
    let kx = 1;
    for (let i = 0; i < count; i++) {
      const dx = this.patternCoords[2 * (start + i)];
      const dy = this.patternCoords[2 * (start + i) + 1];
      x += dx;
      y += dy;
      if (i === 0) {
        kx = Math.cos((y / COORD_FACTOR) * (Math.PI / 180));
      } else {
        lengths[i] = lengths[i - 1] + Math.hypot(dx * kx, dy);
      }
      positions[2 * i] = x / COORD_FACTOR;
      positions[2 * i + 1] = y / COORD_FACTOR;
    }
    this.positions[pattern] = positions;
    this.lengths[pattern] = lengths;
    return positions;
  }

  /**
   * Seconds after the trip's first arrival at each pattern vertex. Between stops, time
   * is interpolated by distance along the path; a dwell is absorbed by the segment
   * leaving the stop.
   */
  private templateTimestamps(template: number): Float32Array {
    let times = this.timestamps[template];
    if (times) return times;
    const pattern = this.templatePattern[template];
    this.patternPositions(pattern);
    const lengths = this.lengths[pattern]!;
    const stopStart = this.patternStopStart[pattern];
    const stops = this.patternStopStart[pattern + 1] - stopStart;
    const first = this.templateStopStart[template];
    times = new Float32Array(this.vertexCount(pattern));
    let departure = this.templateDwell[first];
    for (let k = 0; k < stops - 1; k++) {
      const a = this.patternStopVertex[stopStart + k];
      const b = this.patternStopVertex[stopStart + k + 1];
      const arrival = departure + this.templateTravel[first + k + 1];
      const span = lengths[b] - lengths[a];
      for (let v = a + 1; v <= b; v++) {
        times[v] = span > 0 ? departure + ((lengths[v] - lengths[a]) / span) * (arrival - departure) : arrival;
      }
      departure = arrival + this.templateDwell[first + k + 1];
    }
    this.timestamps[template] = times;
    return times;
  }

  private isActive(day: number, service: number): boolean {
    return (this.active[day * this.bitsetBytes + (service >> 3)] & (1 << (service & 7))) !== 0;
  }

  private bucketKey(start: number, template: number): string {
    const duration = this.templateDuration[template];
    const [, slotSeconds, prefix] =
      DURATION_TIERS.find(([maxDuration]) => duration <= maxDuration) ?? DURATION_TIERS[DURATION_TIERS.length - 1];
    return `${prefix}-${Math.floor(start / slotSeconds)}`;
  }

  /**
   * Every trip running during the given service day, with timestamps in seconds after
   * that day's midnight, split into buckets by duration tier and start slot (see
   * DURATION_TIERS). Trips from the previous
   * service day that run past midnight are included, shifted back by 24 hours (so
   * their start, and bucket slot, may be negative).
   */
  buildDay(day: number): DayTripBuckets {
    const starts: number[] = [];
    const templates: number[] = [];
    const collect = (serviceDay: number, offset: number, minEnd: number) => {
      if (serviceDay < 0 || serviceDay >= this.days) return;
      for (let s = 0; s < this.services; s++) {
        if (!this.isActive(serviceDay, s)) continue;
        for (let i = this.serviceTripStart[s]; i < this.serviceTripStart[s + 1]; i++) {
          const template = this.tripTemplate[i];
          if (this.tripStart[i] + this.templateDuration[template] <= minEnd) continue;
          starts.push(this.tripStart[i] + offset);
          templates.push(template);
        }
      }
    };
    collect(day - 1, -SECONDS_PER_DAY, SECONDS_PER_DAY);
    collect(day, 0, -1);

    let vertices = 0;
    for (const template of templates) vertices += this.vertexCount(this.templatePattern[template]);

    const groups = new Map<string, number[]>();
    for (let i = 0; i < starts.length; i++) {
      const key =
        vertices < SINGLE_BUCKET_MAX_VERTICES ? "all" : this.bucketKey(starts[i], templates[i]);
      let group = groups.get(key);
      if (!group) groups.set(key, (group = []));
      group.push(i);
    }

    const buckets: TripBucket[] = [];
    for (const [key, trips] of groups) {
      let minStartSec = Infinity;
      let maxEndSec = -Infinity;
      for (const i of trips) {
        minStartSec = Math.min(minStartSec, starts[i]);
        maxEndSec = Math.max(maxEndSec, starts[i] + this.templateDuration[templates[i]]);
      }
      buckets.push({
        key,
        minStartSec,
        maxEndSec,
        data: this.buildTrips(trips.map((i) => starts[i]), trips.map((i) => templates[i])),
      });
    }
    buckets.sort((a, b) => a.minStartSec - b.minStartSec);
    return { trips: starts.length, vertices, buckets };
  }

  private buildTrips(starts: number[], templates: number[]): DayTrips {
    const length = starts.length;
    const startIndices = new Uint32Array(length);
    let vertices = 0;
    for (let i = 0; i < length; i++) {
      startIndices[i] = vertices;
      vertices += this.vertexCount(this.templatePattern[templates[i]]);
    }
    const positions = new Float64Array(vertices * 2);
    const timestamps = new Float32Array(vertices);
    for (let i = 0; i < length; i++) {
      const template = templates[i];
      const offset = startIndices[i];
      positions.set(this.patternPositions(this.templatePattern[template]), offset * 2);
      const relative = this.templateTimestamps(template);
      const start = starts[i];
      for (let v = 0; v < relative.length; v++) timestamps[offset + v] = start + relative[v];
    }

    return {
      length,
      startIndices,
      attributes: {
        getPath: { value: positions, size: 2 },
        getTimestamps: { value: timestamps, size: 1 },
      },
    };
  }
}

/** One mode's buckets for a day, with the per-mode style the merged buckets bake in. */
export type ModeDayBuckets = {
  buckets: TripBucket[];
  /** Mode colour, RGBA 0-255. */
  color: readonly [number, number, number, number];
  /** Trip trail width in metres. */
  widthMeters: number;
};

/**
 * Merges several modes' day buckets into one shared set of buckets with the same keys,
 * so the timeline draws one TripsLayer per bucket instead of one per mode and bucket.
 * Within each bucket, modes are appended in the given order (pass them in draw order, so
 * later modes draw on top), and each vertex gets its mode's colour and width.
 *
 * Buckets keyed "all" (small modes kept in one bucket) are merged into one shared "all"
 * bucket, which is always active, as before.
 */
export function mergeModeBuckets(modes: ModeDayBuckets[]): TripBucket[] {
  const groups = new Map<string, { mode: ModeDayBuckets; bucket: TripBucket }[]>();
  for (const mode of modes) {
    for (const bucket of mode.buckets) {
      let group = groups.get(bucket.key);
      if (!group) groups.set(bucket.key, (group = []));
      group.push({ mode, bucket });
    }
  }

  const merged: TripBucket[] = [];
  for (const [key, parts] of groups) {
    let trips = 0;
    let vertices = 0;
    let minStartSec = Infinity;
    let maxEndSec = -Infinity;
    for (const { bucket } of parts) {
      trips += bucket.data.length;
      vertices += bucket.data.attributes.getTimestamps.value.length;
      minStartSec = Math.min(minStartSec, bucket.minStartSec);
      maxEndSec = Math.max(maxEndSec, bucket.maxEndSec);
    }
    const startIndices = new Uint32Array(trips);
    const positions = new Float64Array(vertices * 2);
    const timestamps = new Float32Array(vertices);
    const colors = new Uint8Array(vertices * 4);
    const widths = new Float32Array(vertices);
    const tripModes = new Uint8Array(trips);
    let tripOffset = 0;
    let vertexOffset = 0;
    for (const { mode, bucket } of parts) {
      const { data } = bucket;
      tripModes.fill(modes.indexOf(mode), tripOffset, tripOffset + data.length);
      const count = data.attributes.getTimestamps.value.length;
      positions.set(data.attributes.getPath.value, vertexOffset * 2);
      timestamps.set(data.attributes.getTimestamps.value, vertexOffset);
      for (let i = 0; i < data.length; i++) {
        startIndices[tripOffset + i] = vertexOffset + data.startIndices[i];
      }
      const [r, g, b, a] = mode.color;
      for (let v = 0; v < count; v++) {
        const c = (vertexOffset + v) * 4;
        colors[c] = r;
        colors[c + 1] = g;
        colors[c + 2] = b;
        colors[c + 3] = a;
        widths[vertexOffset + v] = mode.widthMeters;
      }
      tripOffset += data.length;
      vertexOffset += count;
    }
    merged.push({
      key,
      minStartSec,
      maxEndSec,
      tripModes,
      data: {
        length: trips,
        startIndices,
        attributes: {
          getPath: { value: positions, size: 2 },
          getTimestamps: { value: timestamps, size: 1 },
          getColor: { value: colors, size: 4 },
          getWidth: { value: widths, size: 1 },
        },
      },
    });
  }
  merged.sort((a, b) => a.minStartSec - b.minStartSec);
  return merged;
}

/**
 * Length of each time slice, in seconds. Each trip polyline is cut into pieces whose
 * segments start within the same slice, so a frame only submits the pieces near the
 * current time instead of whole trips of 30-180+ minutes.
 */
export const TIME_SLICE_SECONDS = 300;

type SlicePiece = {
  bucket: TripBucket;
  /** First and last vertex (inclusive) of the piece within its bucket's arrays. */
  from: number;
  to: number;
  /** Index of the mode in the merge input (draw order); pieces are sorted by it. */
  mode: number;
};

/**
 * Splits merged buckets into time slices of TIME_SLICE_SECONDS. A segment from vertex i
 * to i+1 belongs to the slice of its start time t[i]; consecutive segments of a trip in
 * the same slice form one piece covering vertices a..b+1. So every segment is in exactly
 * one slice, and the vertex on a slice boundary ends one piece and starts the next, which
 * keeps the trail joined across slices.
 *
 * Each slice's [minStartSec, maxEndSec] spans all its vertices, including the boundary
 * vertex that may lie past the slice end, so both slices are visible while a trail
 * crosses a boundary. Within a slice, pieces are ordered by mode draw order.
 *
 */
export function sliceMergedBuckets(merged: TripBucket[], sliceSeconds = TIME_SLICE_SECONDS): TripBucket[] {
  const slices = new Map<number, SlicePiece[]>();
  for (const bucket of merged) {
    const { data } = bucket;
    const ts = data.attributes.getTimestamps.value;
    const count = data.length;
    for (let p = 0; p < count; p++) {
      const start = data.startIndices[p];
      const end = p + 1 < count ? data.startIndices[p + 1] : ts.length;
      if (end - start < 2) continue;
      const mode = bucket.tripModes ? bucket.tripModes[p] : 0;
      let pieceStart = start;
      let slice = Math.floor(ts[start] / sliceSeconds);
      for (let i = start; i < end - 1; i++) {
        const last = i === end - 2;
        const nextSlice = last ? slice : Math.floor(ts[i + 1] / sliceSeconds);
        if (last || nextSlice !== slice) {
          let pieces = slices.get(slice);
          if (!pieces) slices.set(slice, (pieces = []));
          pieces.push({ bucket, from: pieceStart, to: i + 1, mode });
          pieceStart = i + 1;
          slice = nextSlice;
        }
      }
    }
  }

  // Mode ids follow first appearance, and merged buckets list modes in draw order.
  const result: TripBucket[] = [];
  for (const [slice, pieces] of [...slices].sort((a, b) => a[0] - b[0])) {
    pieces.sort((a, b) => a.mode - b.mode);
    let vertices = 0;
    let minStartSec = Infinity;
    let maxEndSec = -Infinity;
    for (const { bucket, from, to } of pieces) {
      vertices += to - from + 1;
      const ts = bucket.data.attributes.getTimestamps.value;
      for (let v = from; v <= to; v++) {
        if (ts[v] < minStartSec) minStartSec = ts[v];
        if (ts[v] > maxEndSec) maxEndSec = ts[v];
      }
    }
    const startIndices = new Uint32Array(pieces.length);
    const positions = new Float64Array(vertices * 2);
    const timestamps = new Float32Array(vertices);
    const colors = new Uint8Array(vertices * 4);
    const widths = new Float32Array(vertices);
    let offset = 0;
    pieces.forEach(({ bucket, from, to }, index) => {
      const a = bucket.data.attributes;
      const length = to - from + 1;
      startIndices[index] = offset;
      positions.set(a.getPath.value.subarray(from * 2, (to + 1) * 2), offset * 2);
      timestamps.set(a.getTimestamps.value.subarray(from, to + 1), offset);
      if (a.getColor) colors.set(a.getColor.value.subarray(from * 4, (to + 1) * 4), offset * 4);
      if (a.getWidth) widths.set(a.getWidth.value.subarray(from, to + 1), offset);
      offset += length;
    });
    result.push({
      key: "t" + slice,
      minStartSec,
      maxEndSec,
      data: {
        length: pieces.length,
        startIndices,
        attributes: {
          getPath: { value: positions, size: 2 },
          getTimestamps: { value: timestamps, size: 1 },
          getColor: { value: colors, size: 4 },
          getWidth: { value: widths, size: 1 },
        },
      },
    });
  }
  return result;
}

/** Whether any trip in the bucket draws at currentTime (trip or its fading trail). */
export function isBucketActive(bucket: TripBucket, currentTime: number, trailLength: number): boolean {
  return bucket.minStartSec <= currentTime && bucket.maxEndSec >= currentTime - trailLength;
}

const schedules = new Map<string, Promise<TripSchedule>>();

/** Fetches and decodes a mode's schedule once; later calls share the same promise. */
export function loadTripSchedule(dataset: TripDataset): Promise<TripSchedule> {
  let schedule = schedules.get(dataset.id);
  if (!schedule) {
    schedule = tripsIndexPath().then((index) => fetchBinary(resolveSibling(index, dataset.file))).then((buffer) => new TripSchedule(buffer));
    schedule.catch(() => schedules.delete(dataset.id));
    schedules.set(dataset.id, schedule);
  }
  return schedule;
}
