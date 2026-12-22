export type IconStyle = {
  /** Icon diameter in metres, clamped to the pixel range below. */
  sizeMeters: number;
  minPixels: number;
  maxPixels: number;
};

export type LineStyle = {
  /** Line width in metres, clamped to the pixel range below. */
  widthMeters: number;
  minPixels: number;
  maxPixels: number;
  /** 0-255 alpha applied to the mode colour. */
  alpha: number;
};

export type TripStyle = {
  /** Trail width in metres, clamped to the pixel range below. */
  widthMeters: number;
  minPixels: number;
  maxPixels: number;
};

export type ModeStyle = {
  /** Lower values draw first, so higher-order modes sit on top of dense networks. */
  drawOrder: number;
  icon: IconStyle;
  line: LineStyle;
  trip: TripStyle;
};

const DEFAULT_STYLE: ModeStyle = {
  drawOrder: 0,
  icon: { sizeMeters: 40, minPixels: 3, maxPixels: 10 },
  line: { widthMeters: 10, minPixels: 1, maxPixels: 3, alpha: 140 },
  trip: { widthMeters: 15, minPixels: 1.5, maxPixels: 4 },
};

const MODE_STYLES: Record<string, ModeStyle> = {
  "4": {
    drawOrder: 0,
    icon: { sizeMeters: 25, minPixels: 2, maxPixels: 9 },
    line: { widthMeters: 8, minPixels: 0.75, maxPixels: 3, alpha: 90 },
    trip: { widthMeters: 12, minPixels: 1.5, maxPixels: 4 },
  },
  "6": {
    drawOrder: 1,
    icon: { sizeMeters: 40, minPixels: 3, maxPixels: 10 },
    line: { widthMeters: 10, minPixels: 1, maxPixels: 3, alpha: 115 },
    trip: { widthMeters: 15, minPixels: 1.5, maxPixels: 4 },
  },
  "3": {
    drawOrder: 2,
    icon: { sizeMeters: 30, minPixels: 3, maxPixels: 10 },
    line: { widthMeters: 12, minPixels: 1.25, maxPixels: 4, alpha: 200 },
    trip: { widthMeters: 16, minPixels: 2, maxPixels: 5 },
  },
  "5": {
    drawOrder: 3,
    icon: { sizeMeters: 60, minPixels: 4, maxPixels: 12 },
    line: { widthMeters: 12, minPixels: 1, maxPixels: 3.5, alpha: 150 },
    trip: { widthMeters: 20, minPixels: 2, maxPixels: 5 },
  },
  "1": {
    drawOrder: 4,
    icon: { sizeMeters: 120, minPixels: 8, maxPixels: 18 },
    line: { widthMeters: 25, minPixels: 2, maxPixels: 5, alpha: 240 },
    trip: { widthMeters: 30, minPixels: 2.5, maxPixels: 6 },
  },
  "2": {
    drawOrder: 5,
    icon: { sizeMeters: 120, minPixels: 8, maxPixels: 18 },
    line: { widthMeters: 25, minPixels: 2, maxPixels: 5, alpha: 240 },
    trip: { widthMeters: 30, minPixels: 2.5, maxPixels: 6 },
  },
  "11": {
    drawOrder: 6,
    icon: { sizeMeters: 100, minPixels: 8, maxPixels: 16 },
    line: { widthMeters: 20, minPixels: 1.75, maxPixels: 4.5, alpha: 230 },
    trip: { widthMeters: 25, minPixels: 2, maxPixels: 5 },
  },
  "10": {
    drawOrder: 7,
    icon: { sizeMeters: 150, minPixels: 10, maxPixels: 20 },
    line: { widthMeters: 30, minPixels: 2, maxPixels: 5, alpha: 240 },
    trip: { widthMeters: 35, minPixels: 3, maxPixels: 6 },
  },
};

export function getModeStyle(modeId: string): ModeStyle {
  return MODE_STYLES[modeId] ?? DEFAULT_STYLE;
}
