#!/usr/bin/env node
// Converts data/gtfs/<mode>/google_transit/stops.txt into compact JSON under
// public/data/stops/ for the map to load at runtime.
//
// Kept rows: stations (location_type 1), and stops (location_type empty or 0)
// whose parent_station is absent from the same file. Platforms of a known
// station, entrances (2), generic nodes (3) and boarding areas (4) are dropped
// so each station renders as a single marker.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { csvRecords } from "./lib/csv.mjs";
import { MODES, PUBLIC_DATA_DIR, gtfsFile } from "./lib/modes.mjs";
import { writeRootManifest } from "./lib/root-manifest.mjs";

const OUT_DIR = join(PUBLIC_DATA_DIR, "stops");

const COORD_DECIMALS = 6;

function readStops(modeId) {
  return csvRecords(readFileSync(gtfsFile(modeId, "stops.txt"), "utf8"));
}

function round(value) {
  const factor = 10 ** COORD_DECIMALS;
  return Math.round(value * factor) / factor;
}

function parseCoord(value, limit) {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function selectStops(stops) {
  const ids = new Set(stops.map((s) => s.stop_id));
  const kept = [];
  let invalidCoords = 0;
  for (const stop of stops) {
    const type = stop.location_type || "0";
    const isStation = type === "1";
    const isStandaloneStop = type === "0" && !ids.has(stop.parent_station);
    if (!isStation && !isStandaloneStop) continue;

    const lat = parseCoord(stop.stop_lat, 90);
    const lon = parseCoord(stop.stop_lon, 180);
    if (lat === null || lon === null || (lat === 0 && lon === 0)) {
      invalidCoords++;
      continue;
    }
    kept.push([stop.stop_id, stop.stop_name, round(lon), round(lat)]);
  }
  return { kept, invalidCoords };
}

mkdirSync(OUT_DIR, { recursive: true });

const manifest = [];
for (const mode of MODES) {
  const stops = readStops(mode.id);
  const { kept, invalidCoords } = selectStops(stops);
  const file = `${mode.id}.json`;
  const json = JSON.stringify(kept);
  writeFileSync(join(OUT_DIR, file), json);
  manifest.push({ ...mode, count: kept.length, file });
  console.log(
    `${mode.id.padStart(2)} ${mode.name.padEnd(15)} raw ${String(stops.length).padStart(6)}` +
      `  kept ${String(kept.length).padStart(6)}  invalid ${invalidCoords}` +
      `  ${(json.length / 1024).toFixed(1)} KiB`,
  );
}

writeFileSync(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Wrote ${manifest.length} datasets and manifest.json to ${OUT_DIR}`);

writeRootManifest();
