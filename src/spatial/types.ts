/**
 * Phase 0 spatial descriptor types.
 *
 * The floor plan is generated from a runtime measurement of the live UI, never
 * from a hand-written map. This file only declares the shape of that data.
 */

export const SPATIAL_SCHEMA = 'niblit.spatial.floorplan/1' as const;

/** One declared UI region. `rect` is null when the region is not in the DOM. */
export type RegionRole = 'shell' | 'chrome' | 'rail' | 'tab' | 'panel' | 'content';

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RegionDeclaration {
  id: string;
  label: string;
  role: RegionRole;
  /** CSS selector of the live element this region is read from. */
  selector: string;
}

export interface MeasuredRegion extends RegionDeclaration {
  /** Page pixels, relative to the shell's top-left corner. Null if absent. */
  rect: PixelRect | null;
  present: boolean;
  source: 'getBoundingClientRect';
}

export interface FloorPlanDescriptor {
  schema: typeof SPATIAL_SCHEMA;
  captured_at: string;
  viewport: { width: number; height: number; device_pixel_ratio: number };
  /** Page coordinates of the shell's top-left corner at capture time. */
  origin: { x: number; y: number };
  /** One uniform scale for every footprint: pixels per metre. */
  pixels_per_metre: number;
  regions: MeasuredRegion[];
}

/** One measured region turned into a platform footprint, in both spaces. */
export interface Footprint {
  region_id: string;
  label: string;
  role: RegionRole;
  pixels: PixelRect;
  metres: { x: number; y: number; w: number; h: number };
  walkable: boolean;
}

/** A gap between two rooms that share a measured edge. */
export interface PlanDoor {
  id: string;
  a: string;
  b: string;
  /** 'x' = the shared wall is vertical, so a body crosses along x. */
  axis: 'x' | 'y';
  edge: number;
  metres: { x: number; y: number; w: number; h: number };
}

export interface SpatialPlan {
  descriptor: FloorPlanDescriptor;
  footprints: Footprint[];
  rooms: Footprint[];
  doors: PlanDoor[];
  /** Plan extent in metres, taken from the shell footprint. */
  bounds: { width: number; height: number };
  pixelsPerMetre: number;
  playerRadius: number;
  spawn: { x: number; y: number };
  terminal: { x: number; y: number; room_id: string };
}
