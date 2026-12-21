export type ModeStyle = {
  /** Lower values draw first, so higher-order modes sit on top of dense stop networks. */
  drawOrder: number;
  /** Icon diameter in metres, clamped to the pixel range below. */
  sizeMeters: number;
  minPixels: number;
  maxPixels: number;
};

const DEFAULT_STYLE: ModeStyle = { drawOrder: 0, sizeMeters: 40, minPixels: 3, maxPixels: 10 };

const MODE_STYLES: Record<string, ModeStyle> = {
  "4": { drawOrder: 0, sizeMeters: 25, minPixels: 2, maxPixels: 9 },
  "6": { drawOrder: 1, sizeMeters: 40, minPixels: 3, maxPixels: 10 },
  "3": { drawOrder: 2, sizeMeters: 30, minPixels: 3, maxPixels: 10 },
  "5": { drawOrder: 3, sizeMeters: 60, minPixels: 4, maxPixels: 12 },
  "1": { drawOrder: 4, sizeMeters: 120, minPixels: 8, maxPixels: 18 },
  "2": { drawOrder: 5, sizeMeters: 120, minPixels: 8, maxPixels: 18 },
  "11": { drawOrder: 6, sizeMeters: 100, minPixels: 8, maxPixels: 16 },
  "10": { drawOrder: 7, sizeMeters: 150, minPixels: 10, maxPixels: 20 },
};

export function getModeStyle(modeId: string): ModeStyle {
  return MODE_STYLES[modeId] ?? DEFAULT_STYLE;
}
