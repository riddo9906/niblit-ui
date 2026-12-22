import { WALKABLE_ROLES } from './layoutRegions';
import type {
  FloorPlanDescriptor,
  Footprint,
  PlanDoor,
  SpatialPlan,
} from './types';

/** Two measured edges within this gap are treated as one shared wall. */
export const EDGE_TOLERANCE_M = 0.06;
/** A shared edge must be at least this long to hold a door of useful width. */
const MIN_SHARED_SPAN_M = 0.5;
export const DOOR_WIDTH_M = 1.4;
/* At least twice the player radius, so a doorway never leaves a dead band
   between the room inset and the passage itself. */
export const DOOR_THICKNESS_M = 0.7;
export const PLAYER_RADIUS_M = 0.25;
export const TERMINAL_REACH_M = 1.6;

/**
 * Turn measured regions into footprints. Only a region with a measured rect
 * becomes a footprint: an absent region contributes nothing, and the same
 * uniform pixels_per_metre divides every rect.
 */
export function buildFootprints(descriptor: FloorPlanDescriptor): Footprint[] {
  const ppm = descriptor.pixels_per_metre;
  if (!Number.isFinite(ppm) || ppm <= 0) {
    throw new Error('pixels_per_metre must be a positive number');
  }
  const footprints: Footprint[] = [];
  for (const region of descriptor.regions) {
    if (!region.rect) continue;
    const { x, y, w, h } = region.rect;
    footprints.push({
      region_id: region.id,
      label: region.label,
      role: region.role,
      pixels: { x, y, w, h },
      metres: { x: x / ppm, y: y / ppm, w: w / ppm, h: h / ppm },
      walkable: WALKABLE_ROLES.has(region.role),
    });
  }
  return footprints;
}

interface SharedEdge {
  axis: 'x' | 'y';
  edge: number;
  span: [number, number];
}

function sharedEdge(a: Footprint, b: Footprint): SharedEdge | null {
  const p = a.metres;
  const q = b.metres;
  const yOverlap = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
  const xOverlap = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);

  // Vertical wall (rooms side by side), crossing along x.
  if (yOverlap >= MIN_SHARED_SPAN_M) {
    const gap = q.x >= p.x ? q.x - (p.x + p.w) : p.x - (q.x + q.w);
    if (Math.abs(gap) <= EDGE_TOLERANCE_M) {
      const edge = q.x >= p.x ? p.x + p.w : q.x + q.w;
      return {
        axis: 'x',
        edge,
        span: [Math.max(p.y, q.y), Math.min(p.y + p.h, q.y + q.h)],
      };
    }
  }
  // Horizontal wall (rooms stacked), crossing along y.
  if (xOverlap >= MIN_SHARED_SPAN_M) {
    const gap = q.y >= p.y ? q.y - (p.y + p.h) : p.y - (q.y + q.h);
    if (Math.abs(gap) <= EDGE_TOLERANCE_M) {
      const edge = q.y >= p.y ? p.y + p.h : q.y + q.h;
      return {
        axis: 'y',
        edge,
        span: [Math.max(p.x, q.x), Math.min(p.x + p.w, q.x + q.w)],
      };
    }
  }
  return null;
}

/**
 * Doors come from the measurement too: where two walkable footprints share a
 * measured edge, the middle of the shared span gets a door. Two panels that do
 * not touch get no door, so neither can be entered through a wall.
 */
export function buildDoors(rooms: Footprint[]): PlanDoor[] {
  const doors: PlanDoor[] = [];
  for (let i = 0; i < rooms.length; i += 1) {
    for (let j = i + 1; j < rooms.length; j += 1) {
      const a = rooms[i];
      const b = rooms[j];
      const shared = sharedEdge(a, b);
      if (!shared) continue;
      const spanLength = shared.span[1] - shared.span[0];
      const centre = (shared.span[0] + shared.span[1]) / 2;
      const width = Math.min(DOOR_WIDTH_M, spanLength * 0.6);
      const metres =
        shared.axis === 'x'
          ? {
              x: shared.edge - DOOR_THICKNESS_M / 2,
              y: centre - width / 2,
              w: DOOR_THICKNESS_M,
              h: width,
            }
          : {
              x: centre - width / 2,
              y: shared.edge - DOOR_THICKNESS_M / 2,
              w: width,
              h: DOOR_THICKNESS_M,
            };
      doors.push({
        id: `${a.region_id}~${b.region_id}`,
        a: a.region_id,
        b: b.region_id,
        axis: shared.axis,
        edge: shared.edge,
        metres,
      });
    }
  }
  return doors;
}

function insideRect(
  rect: { x: number; y: number; w: number; h: number },
  x: number,
  y: number,
  padX: number,
  padY: number,
): boolean {
  return (
    x >= rect.x + padX &&
    x <= rect.x + rect.w - padX &&
    y >= rect.y + padY &&
    y <= rect.y + rect.h - padY
  );
}

/** True when a body centred at (x, y) stands on a floor and not in a wall. */
export function isWalkable(plan: Pick<SpatialPlan, 'rooms' | 'doors' | 'playerRadius'>, x: number, y: number): boolean {
  const r = plan.playerRadius;
  for (const room of plan.rooms) {
    if (insideRect(room.metres, x, y, r, r)) return true;
  }
  // A door is a short corridor through the shared wall. It is padded along the
  // span only, so the body can cross the wall's thickness.
  for (const door of plan.doors) {
    const padAlong = r * 0.9;
    if (door.axis === 'x' ? insideRect(door.metres, x, y, 0, padAlong) : insideRect(door.metres, x, y, padAlong, 0)) {
      return true;
    }
  }
  return false;
}

/**
 * Move a body by (dx, dy) and stop at a measured wall. Each axis is tried on
 * its own, so a body slides along a wall instead of sticking to it.
 */
export function resolveMove(
  plan: Pick<SpatialPlan, 'rooms' | 'doors' | 'playerRadius'>,
  from: { x: number; y: number },
  dx: number,
  dy: number,
): { x: number; y: number } {
  let { x, y } = from;
  if (dx !== 0 && isWalkable(plan, x + dx, y)) x += dx;
  if (dy !== 0 && isWalkable(plan, x, y + dy)) y += dy;
  return { x, y };
}

function largestRoom(rooms: Footprint[]): Footprint | null {
  let best: Footprint | null = null;
  for (const room of rooms) {
    if (!best || room.metres.w * room.metres.h > best.metres.w * best.metres.h) best = room;
  }
  return best;
}

function clamp(value: number, low: number, high: number): number {
  if (high < low) return (low + high) / 2;
  return Math.max(low, Math.min(high, value));
}

/**
 * Build the walkable plan. Spawn and terminal are placed from the measured
 * content room, not from fixed numbers, so both follow a resized window.
 */
export function buildSpatialPlan(descriptor: FloorPlanDescriptor): SpatialPlan {
  const footprints = buildFootprints(descriptor);
  const rooms = footprints.filter((f) => f.walkable);
  const doors = buildDoors(rooms);
  // The plan covers every measured footprint, so a region that sits outside the
  // shell box (a rail scrolled past the fold) is still drawn, not hidden.
  const bounds = footprints.length
    ? {
        width: Math.max(...footprints.map((f) => f.metres.x + f.metres.w)),
        height: Math.max(...footprints.map((f) => f.metres.y + f.metres.h)),
      }
    : { width: 0, height: 0 };

  const room = largestRoom(rooms);
  const r = PLAYER_RADIUS_M;
  const spawn = room
    ? {
        x: clamp(room.metres.x + room.metres.w / 2, room.metres.x + r, room.metres.x + room.metres.w - r),
        y: clamp(room.metres.y + room.metres.h / 2, room.metres.y + r, room.metres.y + room.metres.h - r),
      }
    : { x: bounds.width / 2, y: bounds.height / 2 };

  const terminal = room
    ? {
        x: clamp(room.metres.x + room.metres.w * 0.5, room.metres.x + 1.2, room.metres.x + room.metres.w - 1.2),
        y: clamp(room.metres.y + 2.4, room.metres.y + 1.2, room.metres.y + room.metres.h - 1.2),
        room_id: room.region_id,
      }
    : { x: spawn.x, y: spawn.y, room_id: 'none' };

  return {
    descriptor,
    footprints,
    rooms,
    doors,
    bounds,
    pixelsPerMetre: descriptor.pixels_per_metre,
    playerRadius: r,
    spawn,
    terminal,
  };
}

export interface ParityResult {
  ok: boolean;
  issues: string[];
}

/**
 * Compare generated footprints with the measured rects they came from. Any
 * difference in position, size or scale is an issue, not a rounding detail.
 */
export function verifyFootprints(descriptor: FloorPlanDescriptor, footprints: Footprint[]): ParityResult {
  const issues: string[] = [];
  const ppm = descriptor.pixels_per_metre;
  const measured = descriptor.regions.filter((region) => region.rect !== null);
  const byFootprint = new Map(footprints.map((f) => [f.region_id, f]));

  if (measured.length !== footprints.length) {
    issues.push(`footprint count ${footprints.length} does not match measured regions ${measured.length}`);
  }

  for (const region of measured) {
    const rect = region.rect;
    if (!rect) continue;
    const footprint = byFootprint.get(region.id);
    if (!footprint) {
      issues.push(`${region.id}: measured rect has no footprint`);
      continue;
    }
    for (const key of ['x', 'y', 'w', 'h'] as const) {
      if (Math.abs(footprint.pixels[key] - rect[key]) > 0.01) {
        issues.push(`${region.id}: pixel ${key} ${footprint.pixels[key]} != measured ${rect[key]}`);
      }
      const expectedMetres = rect[key] / ppm;
      if (Math.abs(footprint.metres[key] - expectedMetres) > 0.001) {
        issues.push(`${region.id}: metre ${key} ${footprint.metres[key]} != ${expectedMetres} (px/ppm)`);
      }
    }
  }

  for (const footprint of footprints) {
    if (!measured.some((region) => region.id === footprint.region_id)) {
      issues.push(`${footprint.region_id}: footprint has no measured rect`);
    }
  }

  return { ok: issues.length === 0, issues };
}
