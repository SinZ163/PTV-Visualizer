import type { IconLayerProps } from "@deck.gl/layers";

// Rasterised well above the largest on-screen size so icons stay crisp on high-DPI displays.
const ICON_SIZE = 128;

// The atlas is a mask: deck.gl keeps only its alpha and tints it with getColor, so the
// ring/dot contrast comes from opacity rather than a second colour.
const STOP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="0 0 128 128">
  <circle cx="64" cy="64" r="56" fill="#fff" fill-opacity="0.4" stroke="#fff" stroke-width="14"/>
  <circle cx="64" cy="64" r="24" fill="#fff"/>
</svg>`;

export const STOP_ICON = "stop";

export const STOP_ICON_ATLAS = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(STOP_ICON_SVG)}`;

export const STOP_ICON_MAPPING: IconLayerProps["iconMapping"] = {
  [STOP_ICON]: { x: 0, y: 0, width: ICON_SIZE, height: ICON_SIZE, mask: true },
};
