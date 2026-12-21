#!/usr/bin/env node
// Converts data/gtfs/<mode>/google_transit/stops.txt into compact JSON under
// public/data/stops/ for the map to load at runtime.
//
// Kept rows: stations (location_type 1), and stops (location_type empty or 0)
// whose parent_station is absent from the same file. Platforms of a known
// station, entrances (2), generic nodes (3) and boarding areas (4) are dropped
// so each station renders as a single marker.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GTFS_DIR = join(ROOT, "data", "gtfs");
const OUT_DIR = join(ROOT, "public", "data", "stops");

const MODES = [
  { id: "1", name: "V/Line train", colour: "#8F1A95" },
  { id: "2", name: "Metro train", colour: "#0072CE" },
  { id: "3", name: "Tram", colour: "#78BE20" },
  { id: "4", name: "Metro bus", colour: "#FF8200" },
  { id: "5", name: "Regional coach", colour: "#C084FC" },
  { id: "6", name: "Regional bus", colour: "#FFC72C" },
  { id: "10", name: "The Overland", colour: "#C2185B" },
  { id: "11", name: "SkyBus", colour: "#E4002B" },
];

const COORD_DECIMALS = 6;

function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function readStops(modeId) {
  const [header, ...rows] = parseCsv(
    readFileSync(join(GTFS_DIR, modeId, "google_transit", "stops.txt"), "utf8"),
  );
  return rows.map((r) => Object.fromEntries(header.map((key, i) => [key, r[i] ?? ""])));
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
