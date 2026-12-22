const DATA_URL = `${import.meta.env.BASE_URL}data/`;

/**
 * Top-level index at data/manifest.json: the path of each dataset's index, relative to
 * data/. In dev these are the unhashed public/data files; production builds rewrite them
 * to content-hashed filenames (see the hash-data-files plugin in vite.config.ts).
 */
export type DataManifest = {
  version: number;
  /** e.g. "stops/manifest.json" (dev) or "stops/manifest.<hash>.json" (production). */
  stops: string;
  shapes: string;
  trips: string;
};

let manifestPromise: Promise<DataManifest> | undefined;

/**
 * Loads data/manifest.json once and shares it between all loaders. Deliberately not tied
 * to any caller's abort signal, so one cancelled load can't fail the others.
 */
export function fetchDataManifest(): Promise<DataManifest> {
  if (!manifestPromise) {
    const promise = fetchJson<DataManifest>("manifest.json");
    promise.catch(() => {
      if (manifestPromise === promise) manifestPromise = undefined;
    });
    manifestPromise = promise;
  }
  return manifestPromise;
}

/** Resolves a file named inside an index JSON relative to that index's own directory. */
export function resolveSibling(indexPath: string, file: string): string {
  const slash = indexPath.lastIndexOf("/");
  return slash < 0 ? file : indexPath.slice(0, slash + 1) + file;
}

async function fetchData(path: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(`${DATA_URL}${path}`, { signal });
  if (!response.ok) {
    throw new Error(`Failed to load ${path}: ${response.status} ${response.statusText}`);
  }
  return response;
}

export async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await fetchData(path, signal)).json() as Promise<T>;
}

export async function fetchBinary(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  return (await fetchData(path, signal)).arrayBuffer();
}
