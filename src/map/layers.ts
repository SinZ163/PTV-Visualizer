import type { Color, Layer } from "@deck.gl/core";
import { IconLayer } from "@deck.gl/layers";
import { getModeStyle } from "./modes";
import { STOP_ICON, STOP_ICON_ATLAS, STOP_ICON_MAPPING } from "./stopIcon";
import type { Stop, StopDataset } from "./stops";

export type LoadedDataset = {
  dataset: StopDataset;
  stops: Stop[];
};

export function stopLayerId(dataset: StopDataset): string {
  return `stops-${dataset.id}`;
}

function hexToColor(hex: string): Color {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
}

function createStopLayer({ dataset, stops }: LoadedDataset): Layer {
  const style = getModeStyle(dataset.id);
  const color = hexToColor(dataset.colour);
  return new IconLayer<Stop>({
    id: stopLayerId(dataset),
    data: stops,
    iconAtlas: STOP_ICON_ATLAS,
    iconMapping: STOP_ICON_MAPPING,
    getIcon: () => STOP_ICON,
    getPosition: (stop) => [stop[2], stop[3]],
    getColor: color,
    getSize: style.sizeMeters,
    sizeUnits: "meters",
    sizeMinPixels: style.minPixels,
    sizeMaxPixels: style.maxPixels,
    billboard: true,
    pickable: true,
    autoHighlight: true,
    highlightColor: [255, 255, 255, 255],
    // Prevents z-fighting against MapLibre's shared depth buffer in interleaved mode
    parameters: { depthCompare: "always" },
  });
}

export function createLayers(datasets: Iterable<LoadedDataset>): Layer[] {
  return [...datasets]
    .sort((a, b) => getModeStyle(a.dataset.id).drawOrder - getModeStyle(b.dataset.id).drawOrder)
    .map(createStopLayer);
}
