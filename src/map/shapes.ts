import { fetchDataManifest, fetchJson, resolveSibling } from "./data";

export type ShapeRoute = {
  id: string;
  shortName: string;
  longName: string;
  colour: string | null;
};

/** A run of track between junctions, drawn once however many shapes share it. */
export type Shape = {
  /** Indices into {@link ShapeCollection.routes} for every route using this track. */
  routes: number[];
  /** Flat [lon, lat, lon, lat, ...] coordinates. */
  path: number[];
};

export type ShapeCollection = {
  routes: ShapeRoute[];
  shapes: Shape[];
};

export type ShapeDataset = {
  id: string;
  name: string;
  colour: string;
  shapeCount: number;
  pointCount: number;
  file: string;
};

/** Path of the shapes index, remembered so {@link fetchShapes} resolves files next to it. */
let indexPath: Promise<string> | undefined;

function shapesIndexPath(): Promise<string> {
  indexPath ??= fetchDataManifest().then((manifest) => manifest.shapes);
  return indexPath;
}

export async function fetchShapeManifest(signal: AbortSignal): Promise<ShapeDataset[]> {
  return fetchJson(await shapesIndexPath(), signal);
}

export async function fetchShapes(dataset: ShapeDataset, signal: AbortSignal): Promise<ShapeCollection> {
  return fetchJson(resolveSibling(await shapesIndexPath(), dataset.file), signal);
}
