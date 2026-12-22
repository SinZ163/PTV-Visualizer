#!/usr/bin/env node
// Converts data/gtfs/<mode>/google_transit/shapes.txt into compact JSON under
// public/data/shapes/ for the map to load at runtime.
//
// Per mode, shapes are rounded to 5 decimals (~1.1 m) with consecutive repeats
// dropped, and shapes used only by rail replacement bus routes are skipped. The
// remaining shapes are merged into one undirected graph of unique edges between
// rounded vertices, so track shared by many shapes is stored once. That graph is
// split into chains at junctions (vertex degree != 2, shape endpoints, and
// wherever the set of routes using the track changes), each chain is simplified
// once with Douglas-Peucker with its endpoints pinned, and the chains are written
// out as the paths to draw. Shapes that share track therefore simplify
// identically instead of drifting apart within the tolerance.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { csvRecords, streamCsv } from "./lib/csv.mjs";
import { MODES, PUBLIC_DATA_DIR, gtfsFile } from "./lib/modes.mjs";
import { writeRootManifest } from "./lib/root-manifest.mjs";

const OUT_DIR = join(PUBLIC_DATA_DIR, "shapes");

const COORD_FACTOR = 1e5;
const SIMPLIFY_TOLERANCE_METERS = 3;
const EARTH_RADIUS_METERS = 6371008.8;
const REPLACEMENT_BUS = /replacement bus/i;

// Integer grid coordinates pack into one exact float key: lon*1e5 + 18e6 < 2^26,
// lat*1e5 + 9e6 < 2^25, so the key stays below 2^51.
const LON_OFFSET = 180 * COORD_FACTOR;
const LAT_OFFSET = 90 * COORD_FACTOR;
const LAT_SPAN = 2 ** 25;
// Edge keys pack two vertex indices, so a mode may have at most 2^26 vertices.
const MAX_VERTICES = 2 ** 26;

function parseCoord(value, limit) {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

/** Douglas-Peucker on a flat [lon, lat, ...] path, measuring in local metres. */
function simplify(path, toleranceMeters) {
  const count = path.length / 2;
  if (count < 3) return path;
  const metersPerDegree = (Math.PI / 180) * EARTH_RADIUS_METERS;
  const kx = metersPerDegree * Math.cos((path[1] * Math.PI) / 180);
  const ky = metersPerDegree;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;
  const stack = [0, count - 1];
  while (stack.length > 0) {
    const end = stack.pop();
    const start = stack.pop();
    const ax = path[2 * start] * kx;
    const ay = path[2 * start + 1] * ky;
    const dx = path[2 * end] * kx - ax;
    const dy = path[2 * end + 1] * ky - ay;
    const lengthSquared = dx * dx + dy * dy;
    let maxDistance = -1;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i++) {
      const px = path[2 * i] * kx - ax;
      const py = path[2 * i + 1] * ky - ay;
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
  const simplified = [];
  for (let i = 0; i < count; i++) {
    if (keep[i]) simplified.push(path[2 * i], path[2 * i + 1]);
  }
  return simplified;
}

/** Collects raw points per shape_id as flat [sequence, lon, lat, ...] arrays. */
async function readShapePoints(modeId) {
  const points = new Map();
  let invalid = 0;
  await streamCsv(gtfsFile(modeId, "shapes.txt"), (row, col) => {
    const lat = parseCoord(row[col.shape_pt_lat], 90);
    const lon = parseCoord(row[col.shape_pt_lon], 180);
    const sequence = Number(row[col.shape_pt_sequence]);
    if (lat === null || lon === null || (lat === 0 && lon === 0) || !Number.isFinite(sequence)) {
      invalid++;
      return;
    }
    const id = row[col.shape_id];
    let shape = points.get(id);
    if (!shape) points.set(id, (shape = []));
    shape.push(sequence, lon, lat);
  });
  return { points, invalid };
}

/**
 * Orders a shape's points by sequence, snaps them to the 5-decimal grid and drops
 * consecutive repeats. Returns grid vertex keys.
 */
function toVertexKeys(raw) {
  const count = raw.length / 3;
  let order = null;
  for (let i = 1; i < count; i++) {
    if (raw[3 * i] < raw[3 * (i - 1)]) {
      order = Array.from({ length: count }, (_, j) => j).sort((a, b) => raw[3 * a] - raw[3 * b]);
      break;
    }
  }
  const keys = [];
  for (let j = 0; j < count; j++) {
    const i = order ? order[j] : j;
    const lon = Math.round(raw[3 * i + 1] * COORD_FACTOR) + LON_OFFSET;
    const lat = Math.round(raw[3 * i + 2] * COORD_FACTOR) + LAT_OFFSET;
    const key = lon * LAT_SPAN + lat;
    if (keys.length > 0 && keys[keys.length - 1] === key) continue;
    keys.push(key);
  }
  return keys;
}

function keyToLonLat(key) {
  const lat = key % LAT_SPAN;
  const lon = (key - lat) / LAT_SPAN;
  return [(lon - LON_OFFSET) / COORD_FACTOR, (lat - LAT_OFFSET) / COORD_FACTOR];
}

/** Maps each shape_id to the set of route_ids whose trips use it. */
function readShapeRoutes(modeId) {
  const shapeRoutes = new Map();
  for (const trip of csvRecords(readFileSync(gtfsFile(modeId, "trips.txt"), "utf8"))) {
    if (!trip.shape_id) continue;
    let routes = shapeRoutes.get(trip.shape_id);
    if (!routes) shapeRoutes.set(trip.shape_id, (routes = new Set()));
    routes.add(trip.route_id);
  }
  return shapeRoutes;
}

function readRoutes(modeId) {
  return new Map(
    csvRecords(readFileSync(gtfsFile(modeId, "routes.txt"), "utf8")).map((route) => [
      route.route_id,
      route,
    ]),
  );
}

// Deterministic 64-bit signature words per route index (xorshift32).
function signature(index) {
  let x = (index + 1) * 2654435761;
  const words = [];
  for (let k = 0; k < 2; k++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    words.push(x >>> 0);
  }
  return words;
}

/**
 * Builds the undirected edge graph over all shape vertices. Each edge records the
 * shapes that traverse it, plus a 64-bit XOR signature of the routes using it so
 * vertices where the route set changes can be found without comparing sets.
 */
function buildGraph(shapes) {
  const vertexIndex = new Map();
  const vertexKeys = [];
  const isEndpoint = [];
  const edgeIndex = new Map();
  const edgeA = [];
  const edgeB = [];
  const edgeShapes = [];

  const vertexOf = (key) => {
    let v = vertexIndex.get(key);
    if (v === undefined) {
      v = vertexKeys.length;
      if (v >= MAX_VERTICES) throw new Error("Too many vertices for edge key packing");
      vertexIndex.set(key, v);
      vertexKeys.push(key);
      isEndpoint.push(false);
    }
    return v;
  };

  shapes.forEach((shape, s) => {
    const vertices = shape.keys.map(vertexOf);
    isEndpoint[vertices[0]] = true;
    isEndpoint[vertices[vertices.length - 1]] = true;
    for (let i = 0; i + 1 < vertices.length; i++) {
      const a = Math.min(vertices[i], vertices[i + 1]);
      const b = Math.max(vertices[i], vertices[i + 1]);
      const key = a * MAX_VERTICES + b;
      let e = edgeIndex.get(key);
      if (e === undefined) {
        e = edgeA.length;
        edgeIndex.set(key, e);
        edgeA.push(a);
        edgeB.push(b);
        edgeShapes.push([]);
      }
      // A shape can traverse the same edge twice (out and back); count it once.
      const list = edgeShapes[e];
      if (list[list.length - 1] !== s) list.push(s);
    }
  });

  const vertexCount = vertexKeys.length;
  const edgeCount = edgeA.length;
  const edgeRoutes = new Array(edgeCount);
  const edgeSigLo = new Uint32Array(edgeCount);
  const edgeSigHi = new Uint32Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    const routeSet = new Set();
    for (const s of edgeShapes[e]) for (const r of shapes[s].routes) routeSet.add(r);
    const sorted = [...routeSet].sort((a, b) => a - b);
    edgeRoutes[e] = sorted;
    let lo = 0;
    let hi = 0;
    for (const r of sorted) {
      const [rlo, rhi] = signature(r);
      lo ^= rlo;
      hi ^= rhi;
    }
    edgeSigLo[e] = lo >>> 0;
    edgeSigHi[e] = hi >>> 0;
  }
  edgeShapes.length = 0;
  const degree = new Int32Array(vertexCount);
  for (let e = 0; e < edgeCount; e++) {
    degree[edgeA[e]]++;
    degree[edgeB[e]]++;
  }
  const offsets = new Int32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) offsets[v + 1] = offsets[v] + degree[v];
  const fill = offsets.slice(0, vertexCount);
  const incident = new Int32Array(2 * edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    incident[fill[edgeA[e]]++] = e;
    incident[fill[edgeB[e]]++] = e;
  }

  const isJunction = new Uint8Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    if (degree[v] !== 2 || isEndpoint[v]) {
      isJunction[v] = 1;
      continue;
    }
    const e1 = incident[offsets[v]];
    const e2 = incident[offsets[v] + 1];
    if (edgeSigLo[e1] !== edgeSigLo[e2] || edgeSigHi[e1] !== edgeSigHi[e2]) isJunction[v] = 1;
  }

  return { vertexKeys, edgeA, edgeB, edgeRoutes, degree, offsets, incident, isJunction };
}

/**
 * Splits the graph into maximal chains between junction vertices so every edge is
 * emitted exactly once. Components with no junction at all (pure cycles) start at
 * their smallest vertex key and close back on it.
 */
function traceChains(graph) {
  const { vertexKeys, edgeA, edgeB, offsets, incident, isJunction } = graph;
  const edgeCount = edgeA.length;
  const used = new Uint8Array(edgeCount);
  const chains = [];
  let loops = 0;

  const other = (e, v) => (edgeA[e] === v ? edgeB[e] : edgeA[e]);
  const nextEdge = (v, previous) => {
    const first = incident[offsets[v]];
    return first === previous ? incident[offsets[v] + 1] : first;
  };
  const walk = (start, firstEdge) => {
    const vertices = [start];
    const edges = [];
    let edge = firstEdge;
    let current = start;
    for (;;) {
      if (used[edge]) throw new Error(`Edge ${edge} traced twice`);
      used[edge] = 1;
      edges.push(edge);
      current = other(edge, current);
      vertices.push(current);
      if (isJunction[current] || current === start) break;
      edge = nextEdge(current, edge);
    }
    return { vertices, edges };
  };

  for (let v = 0; v < vertexKeys.length; v++) {
    if (!isJunction[v]) continue;
    for (let i = offsets[v]; i < offsets[v + 1]; i++) {
      if (!used[incident[i]]) chains.push(walk(v, incident[i]));
    }
  }

  const leftover = [];
  for (let e = 0; e < edgeCount; e++) {
    if (!used[e]) leftover.push(edgeA[e], edgeB[e]);
  }
  if (leftover.length > 0) {
    const starts = [...new Set(leftover)].sort((a, b) => vertexKeys[a] - vertexKeys[b]);
    for (const v of starts) {
      for (let i = offsets[v]; i < offsets[v + 1]; i++) {
        if (!used[incident[i]]) {
          chains.push(walk(v, incident[i]));
          loops++;
        }
      }
    }
  }

  let covered = 0;
  for (const chain of chains) covered += chain.edges.length;
  for (let e = 0; e < edgeCount; e++) {
    if (!used[e]) throw new Error(`Edge ${e} not covered by any chain`);
  }
  if (covered !== edgeCount) throw new Error(`Chains cover ${covered} edges, expected ${edgeCount}`);

  return { chains, loops, covered };
}

async function buildMode(mode) {
  const routes = readRoutes(mode.id);
  const shapeRoutes = readShapeRoutes(mode.id);
  const { points, invalid } = await readShapePoints(mode.id);

  const routeList = [];
  const routeIndex = new Map();
  const indexOfRoute = (routeId) => {
    if (!routeIndex.has(routeId)) {
      const route = routes.get(routeId);
      routeIndex.set(routeId, routeList.length);
      routeList.push({
        id: routeId,
        shortName: route?.route_short_name ?? "",
        longName: route?.route_long_name ?? "",
        colour: route?.route_color ? `#${route.route_color}` : null,
      });
    }
    return routeIndex.get(routeId);
  };

  const isReplacement = (routeId) => REPLACEMENT_BUS.test(routes.get(routeId)?.route_short_name ?? "");
  const shapes = [];
  let rawPoints = 0;
  let roundedPoints = 0;
  let replacementShapes = 0;
  for (const [shapeId, raw] of points) {
    rawPoints += raw.length / 3;
    const routeIds = [...(shapeRoutes.get(shapeId) ?? [])];
    if (routeIds.length > 0 && routeIds.every(isReplacement)) {
      replacementShapes++;
      continue;
    }
    const keys = toVertexKeys(raw);
    if (keys.length < 2) continue;
    roundedPoints += keys.length;
    shapes.push({ routes: routeIds.map(indexOfRoute), keys });
  }
  points.clear();

  const graph = buildGraph(shapes);
  const { chains, loops, covered } = traceChains(graph);
  const junctions = graph.isJunction.reduce((sum, j) => sum + j, 0);

  let chainPoints = 0;
  let pointCount = 0;
  const output = [];
  for (const { vertices, edges } of chains) {
    const path = [];
    for (const v of vertices) path.push(...keyToLonLat(graph.vertexKeys[v]));
    chainPoints += vertices.length;
    const simplified = simplify(path, SIMPLIFY_TOLERANCE_METERS);
    pointCount += simplified.length / 2;
    output.push({ routes: graph.edgeRoutes[edges[0]], path: simplified });
  }

  const file = `${mode.id}.json`;
  const json = JSON.stringify({ routes: routeList, shapes: output });
  writeFileSync(join(OUT_DIR, file), json);

  console.log(
    `${mode.id.padStart(2)} ${mode.name.padEnd(15)} shapes ${String(shapes.length).padStart(5)}` +
      `  vertices ${String(graph.vertexKeys.length).padStart(7)}  edges ${String(graph.edgeA.length).padStart(7)}` +
      `  junctions ${String(junctions).padStart(5)}  chains ${String(chains.length).padStart(5)}  loops ${loops}` +
      `  covered ${covered === graph.edgeA.length ? "all" : covered}` +
      `\n   points ${rawPoints} raw -> ${roundedPoints} rounded -> ${chainPoints} on chains -> ${pointCount} simplified` +
      `  replacement ${replacementShapes}  invalid ${invalid}` +
      `  ${(json.length / 1024).toFixed(0)} KiB (${(gzipSync(json).length / 1024).toFixed(0)} KiB gz)`,
  );
  return { ...mode, shapeCount: output.length, pointCount, file };
}

mkdirSync(OUT_DIR, { recursive: true });

console.log(`Shared-segment chains, simplified with ${SIMPLIFY_TOLERANCE_METERS} m Douglas-Peucker`);
const manifest = [];
for (const mode of MODES) manifest.push(await buildMode(mode));

writeFileSync(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Wrote ${manifest.length} datasets and manifest.json to ${OUT_DIR}`);

writeRootManifest();
