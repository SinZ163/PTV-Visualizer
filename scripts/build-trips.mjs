#!/usr/bin/env node
// Converts each mode's GTFS schedule (calendar, trips, stop_times, shapes) into one
// compact little-endian binary file under public/data/trips/ for TripsLayer playback.
//
// Trips are heavily repetitive, so they are factored into three tables:
//   - patterns: a shape (shape ids with identical points share one) plus the
//     distances of the stops served along it. Its geometry
//     is the shape cut to the first..last stop, rounded to 5 decimals, with a vertex
//     at every stop and Douglas-Peucker simplification between stops (stops pinned).
//   - templates: a pattern plus the run time to each stop and the dwell at each stop,
//     relative to the trip's first arrival.
//   - trips: a template plus a start time, grouped by service so a day's trips are a
//     few contiguous ranges.
// The browser interpolates each template's stop times along its pattern by distance,
// then offsets the result by each trip's start time.
//
// Calendars are resolved at build time: for every date in the feed's range, a bitmap
// records which services run (calendar weekday/date rules plus calendar_dates
// additions and removals). GTFS times past 24:00 are kept as plain seconds from the
// service day's midnight (25:30:00 = 91800).
//
// File layout: a Uint32[12] header (magic, version, days, services, patterns,
// vertices, patternStops, templates, templateStops, trips, bitsetBytes, 0), then
// these sections in order, each padded to a multiple of 4 bytes:
//   Uint8   active[days * bitsetBytes]        bit s of day d: service s runs on day d
//   Uint32  patternVertexStart[patterns + 1]
//   Int32   patternCoords[vertices * 2]       lon/lat * 1e5, delta-coded per pattern
//   Uint32  patternStopStart[patterns + 1]
//   Uint32  patternStopVertex[patternStops]   vertex index of each stop within its pattern
//   Uint32  templatePattern[templates]
//   Uint16  templateTravel[templateStops]     seconds from previous departure (0 for first stop)
//   Uint16  templateDwell[templateStops]      seconds from arrival to departure
//   Uint32  serviceTripStart[services + 1]
//   Uint32  tripTemplate[trips]
//   Uint32  tripStart[trips]                  first arrival, seconds after service-day midnight
// A template's stops line up with its pattern's stops, so templateStops is the sum of
// the stop counts of each template's pattern.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { csvRecords, streamCsv } from "./lib/csv.mjs";
import { MODES, PUBLIC_DATA_DIR, gtfsFile } from "./lib/modes.mjs";
import { writeRootManifest } from "./lib/root-manifest.mjs";

const OUT_DIR = join(PUBLIC_DATA_DIR, "trips");

const MAGIC = 0x50545654; // "TVTP" read little-endian
const VERSION = 1;
const COORD_FACTOR = 1e5;
// Looser than the static shapes (3 m): every trip on a day carries its own copy of its
// pattern's vertices on the GPU, so vertex count is the main playback cost.
const SIMPLIFY_TOLERANCE_METERS = 5;
const EARTH_RADIUS_METERS = 6371008.8;
const REPLACEMENT_BUS = /replacement bus/i;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MAX_UINT16 = 0xffff;

const dayNumber = (yyyymmdd) =>
  Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8)) / 864e5;
const isoDate = (day) => new Date(day * 864e5).toISOString().slice(0, 10);

/** Parses a GTFS time (H:MM:SS, hours may exceed 23) into seconds; NaN when blank. */
function parseTime(value) {
  if (value.trim() === "") return NaN;
  const [h, m, s] = value.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}

function readCalendar(modeId) {
  return {
    calendar: csvRecords(readFileSync(gtfsFile(modeId, "calendar.txt"), "utf8")),
    calendarDates: csvRecords(readFileSync(gtfsFile(modeId, "calendar_dates.txt"), "utf8")),
  };
}

/** Assigns service indices and resolves which services run on each day of the range. */
function resolveServices({ calendar, calendarDates }, firstDay, days) {
  const serviceIndex = new Map();
  const indexOf = (id) => {
    if (!serviceIndex.has(id)) serviceIndex.set(id, serviceIndex.size);
    return serviceIndex.get(id);
  };
  for (const row of calendar) indexOf(row.service_id);
  for (const row of calendarDates) indexOf(row.service_id);

  const services = serviceIndex.size;
  const bitsetBytes = Math.ceil(services / 8);
  const active = new Uint8Array(days * bitsetBytes);
  const set = (day, s, on) => {
    const byte = day * bitsetBytes + (s >> 3);
    if (on) active[byte] |= 1 << (s & 7);
    else active[byte] &= ~(1 << (s & 7));
  };
  for (const row of calendar) {
    const s = serviceIndex.get(row.service_id);
    const start = Math.max(dayNumber(row.start_date), firstDay);
    const end = Math.min(dayNumber(row.end_date), firstDay + days - 1);
    for (let day = start; day <= end; day++) {
      if (row[WEEKDAYS[new Date(day * 864e5).getUTCDay()]] === "1") set(day - firstDay, s, true);
    }
  }
  for (const row of calendarDates) {
    const day = dayNumber(row.date) - firstDay;
    if (day < 0 || day >= days) continue;
    if (row.exception_type === "1") set(day, serviceIndex.get(row.service_id), true);
    else if (row.exception_type === "2") set(day, serviceIndex.get(row.service_id), false);
  }
  return { serviceIndex, services, bitsetBytes, active };
}

/** Douglas-Peucker keep-mask over integer grid points, measuring in local metres. */
function simplifyMask(xs, ys, toleranceMeters) {
  const count = xs.length;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;
  if (count < 3) return keep;
  const metersPerUnit = ((Math.PI / 180) * EARTH_RADIUS_METERS) / COORD_FACTOR;
  const ky = metersPerUnit;
  const kx = metersPerUnit * Math.cos((ys[0] / COORD_FACTOR) * (Math.PI / 180));
  const stack = [0, count - 1];
  while (stack.length > 0) {
    const end = stack.pop();
    const start = stack.pop();
    const ax = xs[start] * kx;
    const ay = ys[start] * ky;
    const dx = xs[end] * kx - ax;
    const dy = ys[end] * ky - ay;
    const lengthSquared = dx * dx + dy * dy;
    let maxDistance = -1;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i++) {
      const px = xs[i] * kx - ax;
      const py = ys[i] * ky - ay;
      const t =
        lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared));
      const distance = Math.hypot(px - t * dx, py - t * dy);
      if (distance > maxDistance) {
        maxDistance = distance;
        maxIndex = i;
      }
    }
    if (maxDistance > toleranceMeters) {
      keep[maxIndex] = 1;
      stack.push(start, maxIndex, maxIndex, end);
    }
  }
  return keep;
}

/**
 * Cuts a shape to its first..last stop and returns rounded grid coordinates with a
 * vertex at every stop, simplified between consecutive stops.
 */
function buildPatternGeometry(shape, stopDists) {
  const { lon, lat, dist } = shape;
  const n = dist.length;
  const first = dist[0];
  const last = dist[n - 1];
  let segment = 0;
  const pointAt = (d) => {
    const target = Math.min(Math.max(d, first), last);
    while (segment < n - 2 && dist[segment + 1] < target) segment++;
    const d0 = dist[segment];
    const d1 = dist[segment + 1] ?? d0;
    const f = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    const j = Math.min(segment + 1, n - 1);
    return [
      Math.round((lon[segment] + f * (lon[j] - lon[segment])) * COORD_FACTOR),
      Math.round((lat[segment] + f * (lat[j] - lat[segment])) * COORD_FACTOR),
    ];
  };

  const xs = [];
  const ys = [];
  const stopVertex = [];
  let raw = 0;
  let start = pointAt(stopDists[0]);
  xs.push(start[0]);
  ys.push(start[1]);
  stopVertex.push(0);
  for (let k = 1; k < stopDists.length; k++) {
    const from = stopDists[k - 1];
    const to = stopDists[k];
    const end = pointAt(to);
    const px = [start[0]];
    const py = [start[1]];
    while (raw < n && dist[raw] <= from) raw++;
    for (; raw < n && dist[raw] < to; raw++) {
      const x = Math.round(lon[raw] * COORD_FACTOR);
      const y = Math.round(lat[raw] * COORD_FACTOR);
      if (x !== px[px.length - 1] || y !== py[py.length - 1]) {
        px.push(x);
        py.push(y);
      }
    }
    const collapsed = end[0] === start[0] && end[1] === start[1] && px.length === 1;
    if (!collapsed) {
      // Keep the stop itself as the final point, even if a raw point rounds onto it.
      if (px.length > 1 && end[0] === px[px.length - 1] && end[1] === py[py.length - 1]) {
        px.pop();
        py.pop();
      }
      px.push(end[0]);
      py.push(end[1]);
      const keep = simplifyMask(px, py, SIMPLIFY_TOLERANCE_METERS);
      for (let i = 1; i < px.length; i++) {
        if (keep[i]) {
          xs.push(px[i]);
          ys.push(py[i]);
        }
      }
      start = end;
    }
    stopVertex.push(xs.length - 1);
  }
  return { xs, ys, stopVertex };
}

/** Reads trips, keeping only those whose service and route can run. */
async function readTrips(modeId, routes, serviceIndex) {
  const trips = new Map();
  let replacement = 0;
  let unknownService = 0;
  await streamCsv(gtfsFile(modeId, "trips.txt"), (row, col) => {
    const route = routes.get(row[col.route_id]);
    if (REPLACEMENT_BUS.test(route?.route_short_name ?? "")) {
      replacement++;
      return;
    }
    const service = serviceIndex.get(row[col.service_id]);
    if (service === undefined) {
      unknownService++;
      return;
    }
    trips.set(row[col.trip_id], { service, shapeId: row[col.shape_id] });
  });
  return { trips, replacement, unknownService };
}

/** Streams stop_times and folds each trip into a pattern, template and start time. */
async function readSchedules(modeId, tripInfo, shapeAlias) {
  const patternIndex = new Map();
  const patterns = [];
  const templateIndex = new Map();
  const templates = [];
  const tripsByService = new Map();
  const stats = { tripsKept: 0, noShape: 0, tooShort: 0, untimed: 0, interpolatedTimes: 0, clamped: 0 };

  let current = null;
  let rows = [];
  const flush = () => {
    if (current === null) return;
    const info = tripInfo.get(current);
    const stopRows = rows;
    rows = [];
    if (!info) return;
    const shapeId = shapeAlias.get(info.shapeId);
    if (shapeId === undefined) {
      stats.noShape++;
      return;
    }
    if (stopRows.some((r, i) => i > 0 && r.seq < stopRows[i - 1].seq)) stopRows.sort((a, b) => a.seq - b.seq);
    if (stopRows.length < 2) {
      stats.tooShort++;
      return;
    }

    const count = stopRows.length;
    const dists = new Array(count);
    let maxDist = 0;
    for (let i = 0; i < count; i++) {
      const d = stopRows[i].dist;
      if (!Number.isFinite(d)) throw new Error(`Trip ${current} has a stop without shape_dist_traveled`);
      maxDist = Math.max(maxDist, d);
      dists[i] = Math.round(maxDist * 100) / 100;
    }

    const arr = stopRows.map((r) => (Number.isNaN(r.arr) ? r.dep : r.arr));
    const dep = stopRows.map((r) => (Number.isNaN(r.dep) ? r.arr : r.dep));
    if (Number.isNaN(arr[0]) || Number.isNaN(dep[count - 1]) || Number.isNaN(arr[count - 1])) {
      stats.untimed++;
      return;
    }
    // Untimed intermediate stops: interpolate by distance between timed neighbours.
    for (let i = 1; i < count - 1; i++) {
      if (!Number.isNaN(arr[i])) continue;
      let j = i + 1;
      while (Number.isNaN(arr[j])) j++;
      const span = dists[j] - dists[i - 1];
      for (let k = i; k < j; k++) {
        const f = span > 0 ? (dists[k] - dists[i - 1]) / span : 0;
        arr[k] = dep[k] = Math.round(dep[i - 1] + f * (arr[j] - dep[i - 1]));
        stats.interpolatedTimes++;
      }
      i = j - 1;
    }
    const start = arr[0];
    const travel = new Array(count);
    const dwell = new Array(count);
    let previous = start;
    for (let i = 0; i < count; i++) {
      let a = arr[i];
      let d = dep[i];
      if (a < previous) {
        a = previous;
        stats.clamped++;
      }
      if (d < a) {
        d = a;
        stats.clamped++;
      }
      travel[i] = a - previous;
      dwell[i] = d - a;
      if (travel[i] > MAX_UINT16 || dwell[i] > MAX_UINT16) {
        throw new Error(`Trip ${current} has a stop gap over ${MAX_UINT16} s`);
      }
      previous = d;
    }

    const patternKey = `${shapeId}|${dists.join(",")}`;
    let p = patternIndex.get(patternKey);
    if (p === undefined) {
      p = patterns.length;
      patternIndex.set(patternKey, p);
      patterns.push({ shapeId, dists });
    }
    const templateKey = `${p}|${travel.join(",")}|${dwell.join(",")}`;
    let t = templateIndex.get(templateKey);
    if (t === undefined) {
      t = templates.length;
      templateIndex.set(templateKey, t);
      let duration = 0;
      for (let i = 0; i < count; i++) duration += travel[i] + (i < count - 1 ? dwell[i] : 0);
      templates.push({ pattern: p, travel, dwell, duration });
    }
    let list = tripsByService.get(info.service);
    if (!list) tripsByService.set(info.service, (list = []));
    list.push(start, t);
    stats.tripsKept++;
  };

  await streamCsv(gtfsFile(modeId, "stop_times.txt"), (row, col) => {
    const id = row[col.trip_id];
    if (id !== current) {
      flush();
      current = id;
    }
    if (!tripInfo.has(id)) return;
    rows.push({
      seq: Number(row[col.stop_sequence]),
      arr: parseTime(row[col.arrival_time]),
      dep: parseTime(row[col.departure_time]),
      dist: row[col.shape_dist_traveled] === "" ? NaN : Number(row[col.shape_dist_traveled]),
    });
  });
  flush();
  return { patterns, templates, tripsByService, stats };
}

/**
 * Reads the raw points of the given shapes, ordered by sequence. Shape ids with
 * identical points and distances share one geometry: `alias` maps every shape id to
 * the id whose geometry is kept in `shapes`.
 */
async function readShapes(modeId, wanted) {
  const raw = new Map();
  await streamCsv(gtfsFile(modeId, "shapes.txt"), (row, col) => {
    const id = row[col.shape_id];
    if (!wanted.has(id)) return;
    let shape = raw.get(id);
    if (!shape) raw.set(id, (shape = []));
    const dist = row[col.shape_dist_traveled];
    if (dist === "") throw new Error(`Shape ${id} has a point without shape_dist_traveled`);
    shape.push(
      Number(row[col.shape_pt_sequence]),
      Number(row[col.shape_pt_lon]),
      Number(row[col.shape_pt_lat]),
      Number(dist),
    );
  });
  const shapes = new Map();
  const alias = new Map();
  const byGeometry = new Map();
  for (const [id, flat] of raw) {
    const count = flat.length / 4;
    const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => flat[4 * a] - flat[4 * b]);
    const shape = {
      lon: order.map((i) => flat[4 * i + 1]),
      lat: order.map((i) => flat[4 * i + 2]),
      dist: order.map((i) => flat[4 * i + 3]),
    };
    const hash = createHash("sha1");
    for (let i = 0; i < count; i++) hash.update(`${shape.lon[i]},${shape.lat[i]},${shape.dist[i]};`);
    const key = hash.digest("base64");
    const canonical = byGeometry.get(key);
    if (canonical === undefined) {
      byGeometry.set(key, id);
      shapes.set(id, shape);
      alias.set(id, id);
    } else {
      alias.set(id, canonical);
    }
  }
  return { shapes, alias };
}

class BinaryWriter {
  parts = [];
  length = 0;
  push(typed) {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    this.parts.push(bytes);
    this.length += bytes.length;
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) {
      this.parts.push(new Uint8Array(pad));
      this.length += pad;
    }
  }
  toBuffer() {
    return Buffer.concat(this.parts, this.length);
  }
}

async function buildMode(mode, calendarData, firstDay, days) {
  const started = Date.now();
  const routes = new Map(
    csvRecords(readFileSync(gtfsFile(mode.id, "routes.txt"), "utf8")).map((r) => [r.route_id, r]),
  );
  const { serviceIndex, services, bitsetBytes, active } = resolveServices(calendarData, firstDay, days);
  const { trips: tripInfo, replacement, unknownService } = await readTrips(mode.id, routes, serviceIndex);
  const { shapes, alias } = await readShapes(
    mode.id,
    new Set([...tripInfo.values()].map((trip) => trip.shapeId)),
  );
  const { patterns, templates, tripsByService, stats } = await readSchedules(mode.id, tripInfo, alias);
  tripInfo.clear();

  const shapeCount = new Set(patterns.map((p) => p.shapeId)).size;

  // Patterns
  const patternVertexStart = new Uint32Array(patterns.length + 1);
  const patternStopStart = new Uint32Array(patterns.length + 1);
  const coordParts = [];
  const stopVertexParts = [];
  let vertexTotal = 0;
  let stopTotal = 0;
  for (let p = 0; p < patterns.length; p++) {
    const shape = shapes.get(patterns[p].shapeId);
    if (!shape) throw new Error(`Pattern ${p} references missing shape ${patterns[p].shapeId}`);
    const { xs, ys, stopVertex } = buildPatternGeometry(shape, patterns[p].dists);
    const coords = new Int32Array(xs.length * 2);
    for (let i = 0; i < xs.length; i++) {
      coords[2 * i] = i === 0 ? xs[i] : xs[i] - xs[i - 1];
      coords[2 * i + 1] = i === 0 ? ys[i] : ys[i] - ys[i - 1];
    }
    coordParts.push(coords);
    stopVertexParts.push(Uint32Array.from(stopVertex));
    patterns[p].vertices = xs.length;
    vertexTotal += xs.length;
    stopTotal += stopVertex.length;
    patternVertexStart[p + 1] = vertexTotal;
    patternStopStart[p + 1] = stopTotal;
  }
  shapes.clear();
  const patternCoords = new Int32Array(vertexTotal * 2);
  const patternStopVertex = new Uint32Array(stopTotal);
  for (let p = 0, c = 0, s = 0; p < patterns.length; p++) {
    patternCoords.set(coordParts[p], c);
    c += coordParts[p].length;
    patternStopVertex.set(stopVertexParts[p], s);
    s += stopVertexParts[p].length;
  }

  // Templates
  const templatePattern = new Uint32Array(templates.length);
  let templateStopTotal = 0;
  for (const t of templates) templateStopTotal += t.travel.length;
  const templateTravel = new Uint16Array(templateStopTotal);
  const templateDwell = new Uint16Array(templateStopTotal);
  for (let t = 0, o = 0; t < templates.length; t++) {
    templatePattern[t] = templates[t].pattern;
    templateTravel.set(templates[t].travel, o);
    templateDwell.set(templates[t].dwell, o);
    o += templates[t].travel.length;
  }

  // Trips, grouped by service and ordered by start time
  const serviceTripStart = new Uint32Array(services + 1);
  const tripTemplate = new Uint32Array(stats.tripsKept);
  const tripStart = new Uint32Array(stats.tripsKept);
  const tripEnd = new Uint32Array(stats.tripsKept);
  for (let s = 0, n = 0; s < services; s++) {
    const list = tripsByService.get(s) ?? [];
    const order = Array.from({ length: list.length / 2 }, (_, i) => i).sort(
      (a, b) => list[2 * a] - list[2 * b] || list[2 * a + 1] - list[2 * b + 1],
    );
    for (const i of order) {
      tripStart[n] = list[2 * i];
      tripTemplate[n] = list[2 * i + 1];
      tripEnd[n] = tripStart[n] + templates[tripTemplate[n]].duration;
      n++;
    }
    serviceTripStart[s + 1] = n;
  }

  // Per-day summary for the date picker and timeline range
  const tripsPerDay = [];
  const endPerDay = [];
  const verticesPerDay = [];
  for (let d = 0; d < days; d++) {
    let trips = 0;
    let end = 0;
    let vertices = 0;
    for (let s = 0; s < services; s++) {
      if (!(active[d * bitsetBytes + (s >> 3)] & (1 << (s & 7)))) continue;
      for (let i = serviceTripStart[s]; i < serviceTripStart[s + 1]; i++) {
        trips++;
        end = Math.max(end, tripEnd[i]);
        vertices += patterns[templates[tripTemplate[i]].pattern].vertices;
      }
    }
    tripsPerDay.push(trips);
    endPerDay.push(end);
    verticesPerDay.push(vertices);
  }

  const writer = new BinaryWriter();
  writer.push(
    Uint32Array.from([
      MAGIC, VERSION, days, services, patterns.length, vertexTotal, stopTotal,
      templates.length, templateStopTotal, stats.tripsKept, bitsetBytes, 0,
    ]),
  );
  for (const section of [
    active, patternVertexStart, patternCoords, patternStopStart, patternStopVertex, templatePattern,
    templateTravel, templateDwell, serviceTripStart, tripTemplate, tripStart,
  ]) {
    writer.push(section);
  }
  const buffer = writer.toBuffer();
  const file = `${mode.id}.bin`;
  writeFileSync(join(OUT_DIR, file), buffer);
  const gzipBytes = gzipSync(buffer, { level: 9 }).length;

  const busiest = Math.max(...tripsPerDay);
  console.log(
    `${mode.id.padStart(2)} ${mode.name.padEnd(15)} trips ${String(stats.tripsKept).padStart(6)}` +
      `  services ${String(services).padStart(5)}  patterns ${String(patterns.length).padStart(5)}` +
      `  shapes ${String(shapeCount).padStart(4)} (of ${String(alias.size).padStart(4)} ids)` +
      `  templates ${String(templates.length).padStart(6)}  vertices ${String(vertexTotal).padStart(7)}` +
      `\n   busiest day ${busiest} trips / ${Math.max(...verticesPerDay)} vertices  latest end ${(Math.max(...endPerDay) / 3600).toFixed(2)} h` +
      `  skipped: replacement ${replacement}, unknown service ${unknownService}, no shape ${stats.noShape},` +
      ` <2 stops ${stats.tooShort}, untimed ${stats.untimed}; interpolated times ${stats.interpolatedTimes}, clamped ${stats.clamped}` +
      `\n   ${(buffer.length / 1024).toFixed(0)} KiB (${(gzipBytes / 1024).toFixed(0)} KiB gz)  ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );

  return {
    ...mode,
    file,
    bytes: buffer.length,
    gzipBytes,
    services,
    trips: stats.tripsKept,
    shapes: shapeCount,
    patterns: patterns.length,
    templates: templates.length,
    vertices: vertexTotal,
    tripsPerDay,
    endPerDay,
    verticesPerDay,
  };
}

mkdirSync(OUT_DIR, { recursive: true });

const calendars = new Map(MODES.map((mode) => [mode.id, readCalendar(mode.id)]));
let firstDay = Infinity;
let lastDay = -Infinity;
for (const { calendar, calendarDates } of calendars.values()) {
  for (const row of calendar) {
    firstDay = Math.min(firstDay, dayNumber(row.start_date));
    lastDay = Math.max(lastDay, dayNumber(row.end_date));
  }
  for (const row of calendarDates) {
    firstDay = Math.min(firstDay, dayNumber(row.date));
    lastDay = Math.max(lastDay, dayNumber(row.date));
  }
}
const days = lastDay - firstDay + 1;
console.log(
  `Trip schedules ${isoDate(firstDay)}..${isoDate(lastDay)} (${days} days), ` +
    `patterns simplified with ${SIMPLIFY_TOLERANCE_METERS} m Douglas-Peucker`,
);

const modes = [];
for (const mode of MODES) modes.push(await buildMode(mode, calendars.get(mode.id), firstDay, days));

const manifest = {
  version: VERSION,
  minDate: isoDate(firstDay),
  maxDate: isoDate(lastDay),
  days,
  modes,
};
writeFileSync(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest));
const total = modes.reduce((sum, m) => sum + m.bytes, 0);
const totalGzip = modes.reduce((sum, m) => sum + m.gzipBytes, 0);
console.log(
  `Wrote ${modes.length} datasets and manifest.json to ${OUT_DIR}: ` +
    `${(total / 1048576).toFixed(2)} MiB (${(totalGzip / 1048576).toFixed(2)} MiB gz)`,
);

writeRootManifest();
