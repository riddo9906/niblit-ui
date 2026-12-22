import { DECLARED_REGIONS } from './layoutRegions';
import {
  SPATIAL_SCHEMA,
  type FloorPlanDescriptor,
  type MeasuredRegion,
  type PixelRect,
} from './types';

/** The one scale used for every footprint: 60 CSS pixels per metre. */
export const PIXELS_PER_METRE = 60;

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Measure the live UI. Every rect comes from `getBoundingClientRect()` on the
 * element its selector names. A region that is not in the DOM, or has no box,
 * is recorded as absent instead of being guessed.
 */
export function measureFloorPlan(doc: Document, now: Date = new Date()): FloorPlanDescriptor {
  const view = doc.defaultView;
  const shell = doc.querySelector('.app-shell');
  const shellRect = shell?.getBoundingClientRect();
  const origin = { x: round2(shellRect?.left ?? 0), y: round2(shellRect?.top ?? 0) };

  const regions: MeasuredRegion[] = DECLARED_REGIONS.map((declared) => {
    const el = doc.querySelector(declared.selector);
    if (!el) {
      return { ...declared, rect: null, present: false, source: 'getBoundingClientRect' };
    }
    const box = el.getBoundingClientRect();
    const present = box.width > 0 && box.height > 0;
    const rect: PixelRect | null = present
      ? {
          x: round2(box.left - origin.x),
          y: round2(box.top - origin.y),
          w: round2(box.width),
          h: round2(box.height),
        }
      : null;
    return { ...declared, rect, present, source: 'getBoundingClientRect' };
  });

  return {
    schema: SPATIAL_SCHEMA,
    captured_at: now.toISOString(),
    viewport: {
      width: view?.innerWidth ?? 0,
      height: view?.innerHeight ?? 0,
      device_pixel_ratio: view?.devicePixelRatio ?? 1,
    },
    origin,
    pixels_per_metre: PIXELS_PER_METRE,
    regions,
  };
}
