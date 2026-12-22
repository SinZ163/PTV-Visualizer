import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const GTFS_DIR = join(ROOT, "data", "gtfs");
export const PUBLIC_DATA_DIR = join(ROOT, "public", "data");

export const MODES = [
  { id: "1", name: "V/Line train", colour: "#8F1A95" },
  { id: "2", name: "Metro train", colour: "#0072CE" },
  { id: "3", name: "Tram", colour: "#78BE20" },
  { id: "4", name: "Metro bus", colour: "#FF8200" },
  { id: "5", name: "Regional coach", colour: "#C084FC" },
  { id: "6", name: "Regional bus", colour: "#FFC72C" },
  { id: "10", name: "The Overland", colour: "#C2185B" },
  { id: "11", name: "SkyBus", colour: "#E4002B" },
];

export function gtfsFile(modeId, name) {
  return join(GTFS_DIR, modeId, "google_transit", name);
}
