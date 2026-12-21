export type Stop = [id: string, name: string, longitude: number, latitude: number];

export type StopDataset = {
  id: string;
  name: string;
  colour: string;
  count: number;
  file: string;
};

const STOPS_URL = `${import.meta.env.BASE_URL}data/stops/`;

async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${STOPS_URL}${path}`, { signal });
  if (!response.ok) {
    throw new Error(`Failed to load ${path}: ${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<T>;
}

export function fetchStopManifest(signal: AbortSignal): Promise<StopDataset[]> {
  return fetchJson("manifest.json", signal);
}

export function fetchStops(dataset: StopDataset, signal: AbortSignal): Promise<Stop[]> {
  return fetchJson(dataset.file, signal);
}
