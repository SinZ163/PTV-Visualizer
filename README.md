# PTV-Visualizer

A web-based visualiser for Public Transport Victoria (PTV) GTFS (General Transit Feed Specification) data.

## Tech Stack

- [SolidJS](https://www.solidjs.com/)
- [TypeScript](https://www.typescriptlang.org/)
- [Vite](https://vite.dev/)
- [MapLibre GL JS](https://maplibre.org/) with [VersaTiles](https://versatiles.org/) base map styles
- [deck.gl](https://deck.gl/) for data layers, interleaved into the MapLibre map

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (with npm)

### Installation

```bash
npm install
```

### Development

Start the local development server:

```bash
npm run dev
```

## Populating Data

The app uses the PTV GTFS Schedule feed, published on the [Transport Victoria Open Data portal](https://opendata.transport.vic.gov.au/dataset/gtfs-schedule). The data lives in `data/`, which is gitignored, so every checkout has to download it.

PTV publishes a single `gtfs.zip`. Inside it is one numbered folder per transport mode, and each of those folders holds its own `google_transit.zip`. To download and extract everything, run these commands from the project root:

```bash
mkdir -p data/gtfs
curl -L -o data/gtfs/gtfs.zip https://data.ptv.vic.gov.au/downloads/gtfs.zip
unzip -o data/gtfs/gtfs.zip -d data/gtfs

for zip in data/gtfs/*/google_transit.zip; do
  unzip -o "$zip" -d "$(dirname "$zip")/google_transit"
done
```

> **Note:** The download is about 300 MB. Once everything is extracted, `data/` takes up about 3 GB.

The resulting layout is:

```text
data/gtfs/
├── gtfs.zip
├── 1/
│   ├── google_transit.zip
│   └── google_transit/   # agency.txt, routes.txt, stops.txt, trips.txt, stop_times.txt, ...
├── 2/
└── ...
```

Each numbered folder holds one transport mode:

| Folder | Mode |
| --- | --- |
| `1` | Regional train (V/Line) |
| `2` | Metropolitan train |
| `3` | Metropolitan tram |
| `4` | Metropolitan bus |
| `5` | Regional coach (V/Line) |
| `6` | Regional bus |
| `10` | Interstate train |
| `11` | SkyBus |

PTV updates the feed regularly. To refresh your local copy, run the same commands again.

### Generating Map Data

The map loads compact JSON generated from the extracted feed. After populating `data/`, run:

```bash
npm run build:stops
npm run build:shapes
npm run build:trips
```

These write one file per transport mode plus a `manifest.json` to `public/data/stops/`, `public/data/shapes/` and `public/data/trips/`, which are gitignored. Re-run them whenever the GTFS data is refreshed. `build:shapes` streams roughly 750 MB of `shapes.txt` and takes a minute or two; `build:trips` also streams about 1.7 GB of `stop_times.txt` and takes several minutes.

Picking a date in the timetable control replaces the static routes with animated vehicles for that service day, with a timeline along the top to play, pause, scrub and change speed.

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Run TypeScript type-checking and build for production (`dist/`) |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Run TypeScript type-checking without emitting files |
| `npm run build:stops` | Generate per-mode stop JSON in `public/data/stops/` from `data/gtfs/` |
| `npm run build:shapes` | Generate per-mode route shape JSON in `public/data/shapes/` from `data/gtfs/` |
| `npm run build:trips` | Generate per-mode binary trip schedules in `public/data/trips/` from `data/gtfs/` |

## Project Structure

```text
.
├── data/               # PTV GTFS data (gitignored, see "Populating Data")
├── index.html          # Application HTML entry point
├── package.json        # Dependencies and npm scripts
├── public/data/        # Generated map data (gitignored, see "Generating Map Data")
├── scripts/            # Data preprocessing scripts
├── tsconfig.json       # TypeScript configuration
├── vite.config.ts      # Vite and SolidJS plugin configuration
└── src/                # Application source code
```
