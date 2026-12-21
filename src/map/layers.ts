import type { Layer } from "@deck.gl/core";
import { ScatterplotLayer } from "@deck.gl/layers";

type Landmark = {
  name: string;
  position: [longitude: number, latitude: number];
};

const LANDMARKS: Landmark[] = [
  { name: "Flinders Street Station", position: [144.9671, -37.8183] },
];

export function createLayers(): Layer[] {
  return [
    new ScatterplotLayer<Landmark>({
      id: "landmarks",
      data: LANDMARKS,
      getPosition: (d) => d.position,
      getRadius: 120,
      radiusMinPixels: 12,
      getFillColor: [255, 170, 0, 235],
      getLineColor: [255, 255, 255],
      lineWidthMinPixels: 2,
      stroked: true,
      pickable: true,
      // Prevents z-fighting against MapLibre's shared depth buffer in interleaved mode
      parameters: { depthCompare: "always" },
    }),
  ];
}
