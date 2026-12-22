import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PUBLIC_DATA_DIR } from "./modes.mjs";

/**
 * Writes the unhashed top-level public/data/manifest.json, which lists each dataset's index
 * (paths relative to data/). The app loads every data file through it, and production
 * builds rewrite its paths to the content-hashed index filenames (see vite.config.ts).
 */
export function writeRootManifest() {
  const manifest = {
    version: 1,
    stops: "stops/manifest.json",
    shapes: "shapes/manifest.json",
    trips: "trips/manifest.json",
  };
  writeFileSync(join(PUBLIC_DATA_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}
