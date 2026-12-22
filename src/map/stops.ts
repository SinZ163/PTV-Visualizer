import { fetchDataManifest, fetchJson, resolveSibling } from "./data";

export type Stop = [id: string, name: string, longitude: number, latitude: number];

export type StopDataset = {
  id: string;
  name: string;
  colour: string;
  count: number;
  file: string;
};

/** Path of the stops index, remembered so {@link fetchStops} resolves files next to it. */
let indexPath: Promise<string> | undefined;

function stopsIndexPath(): Promise<string> {
  indexPath ??= fetchDataManifest().then((manifest) => manifest.stops);
  return indexPath;
}

export async function fetchStopManifest(signal: AbortSignal): Promise<StopDataset[]> {
  return fetchJson(await stopsIndexPath(), signal);
}

export async function fetchStops(dataset: StopDataset, signal: AbortSignal): Promise<Stop[]> {
  return fetchJson(resolveSibling(await stopsIndexPath(), dataset.file), signal);
}
