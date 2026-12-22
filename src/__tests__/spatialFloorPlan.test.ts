import { describe, expect, it } from 'vitest';
import {
  PLAYER_RADIUS_M,
  buildDoors,
  buildFootprints,
  buildSpatialPlan,
  isWalkable,
  resolveMove,
  verifyFootprints,
} from '../spatial/floorPlanGeometry';
import { SPATIAL_SCHEMA, type FloorPlanDescriptor, type MeasuredRegion } from '../spatial/types';

const PPM = 60;

function region(
  id: string,
  label: string,
  role: MeasuredRegion['role'],
  rect: MeasuredRegion['rect'],
  selector = `.${id}`,
): MeasuredRegion {
  return { id, label, role, selector, rect, present: rect !== null, source: 'getBoundingClientRect' };
}

/** A fixed stand-in for one captured measurement: 1600x900 shell, 60 px/m. */
function descriptor(overrides: Partial<Record<string, MeasuredRegion['rect']>> = {}): FloorPlanDescriptor {
  const rectFor = (key: string, fallback: MeasuredRegion['rect']) =>
    key in overrides ? overrides[key] ?? null : fallback;
  return {
    schema: SPATIAL_SCHEMA,
    captured_at: '2026-12-14T00:00:00.000Z',
    viewport: { width: 1600, height: 1000, device_pixel_ratio: 1 },
    origin: { x: 0, y: 0 },
    pixels_per_metre: PPM,
    regions: [
      region('shell', 'Application shell', 'shell', rectFor('shell', { x: 0, y: 0, w: 1600, h: 900 })),
      region('header', 'Header bar', 'chrome', rectFor('header', { x: 0, y: 0, w: 1600, h: 56 })),
      region('rail', 'Navigation rail', 'rail', rectFor('rail', { x: 0, y: 56, w: 232, h: 808 })),
      region('open_tab', 'Open workspace tab', 'tab', rectFor('open_tab', { x: 10, y: 120, w: 212, h: 44 })),
      region('content', 'Workspace content', 'content', rectFor('content', { x: 233, y: 56, w: 1167, h: 808 })),
      region('inspector', 'System inspector panel', 'panel', rectFor('inspector', { x: 1401, y: 56, w: 199, h: 808 })),
      region('footer', 'Status bar', 'chrome', rectFor('footer', { x: 0, y: 864, w: 1600, h: 36 })),
    ],
  };
}

describe('spatial floor plan geometry', () => {
  it('turns measured rects into footprints with one uniform scale', () => {
    const footprints = buildFootprints(descriptor());
    expect(footprints).toHaveLength(7);
    for (const footprint of footprints) {
      expect(footprint.metres.x).toBeCloseTo(footprint.pixels.x / PPM, 6);
      expect(footprint.metres.y).toBeCloseTo(footprint.pixels.y / PPM, 6);
      expect(footprint.metres.w).toBeCloseTo(footprint.pixels.w / PPM, 6);
      expect(footprint.metres.h).toBeCloseTo(footprint.pixels.h / PPM, 6);
    }
    const content = footprints.find((f) => f.region_id === 'content');
    expect(content?.metres.w).toBeCloseTo(19.45, 6);
    expect(content?.walkable).toBe(true);
    expect(footprints.find((f) => f.region_id === 'header')?.walkable).toBe(false);
  });

  it('creates no room for a tab that is not open', () => {
    const plan = buildSpatialPlan(descriptor({ open_tab: null }));
    expect(plan.footprints.some((f) => f.region_id === 'open_tab')).toBe(false);
    expect(plan.rooms.map((room) => room.region_id).sort()).toEqual(['content', 'inspector', 'rail']);
  });

  it('puts a door only where two walkable footprints share a measured edge', () => {
    const plan = buildSpatialPlan(descriptor());
    expect(plan.doors.map((door) => door.id).sort()).toEqual(['content~inspector', 'rail~content']);
    // Header and footer are not walkable, so they never get a door.
    expect(plan.doors.some((door) => door.id.includes('header') || door.id.includes('footer'))).toBe(false);
  });

  it('blocks the measured panel wall and allows the door gap', () => {
    const plan = buildSpatialPlan(descriptor());
    const railEdge = plan.footprints.find((f) => f.region_id === 'rail')!.metres;
    const wallX = railEdge.x + railEdge.w;

    // Away from the door, a body stops at the wall.
    let away = { x: 5, y: 2 };
    for (let i = 0; i < 40; i += 1) away = resolveMove(plan, away, -0.1, 0);
    expect(away.x).toBeGreaterThan(wallX);

    // At the door, the same body crosses into the rail.
    const door = plan.doors.find((item) => item.id === 'rail~content')!;
    let through = { x: 5, y: door.metres.y + door.metres.h / 2 };
    for (let i = 0; i < 40; i += 1) through = resolveMove(plan, through, -0.1, 0);
    expect(through.x).toBeLessThan(wallX);
    expect(isWalkable(plan, through.x, through.y)).toBe(true);
  });

  it('keeps the player out of the header and footer bands', () => {
    const plan = buildSpatialPlan(descriptor());
    expect(isWalkable(plan, 12, 0.2)).toBe(false);
    expect(isWalkable(plan, 12, 14.9)).toBe(false);
    expect(isWalkable(plan, plan.spawn.x, plan.spawn.y)).toBe(true);
    expect(plan.playerRadius).toBe(PLAYER_RADIUS_M);
  });

  it('places the terminal inside the measured content room', () => {
    const plan = buildSpatialPlan(descriptor());
    const content = plan.footprints.find((f) => f.region_id === 'content')!;
    expect(plan.terminal.room_id).toBe('content');
    expect(plan.terminal.x).toBeGreaterThan(content.metres.x);
    expect(plan.terminal.x).toBeLessThan(content.metres.x + content.metres.w);
    expect(plan.terminal.y).toBeGreaterThan(content.metres.y);
    expect(plan.terminal.y).toBeLessThan(content.metres.y + content.metres.h);
  });

  it('reports parity for generated footprints and catches a changed one', () => {
    const source = descriptor();
    const plan = buildSpatialPlan(source);
    expect(verifyFootprints(source, plan.footprints)).toEqual({ ok: true, issues: [] });

    const tampered = plan.footprints.map((footprint) =>
      footprint.region_id === 'content'
        ? { ...footprint, pixels: { ...footprint.pixels, x: footprint.pixels.x + 3 } }
        : footprint,
    );
    const result = verifyFootprints(source, tampered);
    expect(result.ok).toBe(false);
    expect(result.issues.join(' ')).toContain('content');
  });

  it('does not invent a door between panels that do not touch', () => {
    const rooms = buildFootprints(descriptor({ inspector: { x: 1200, y: 56, w: 199, h: 808 } })).filter(
      (f) => f.walkable,
    );
    // inspector now overlaps content, so it is not a shared edge either.
    expect(buildDoors(rooms).some((door) => door.id.includes('inspector'))).toBe(false);
  });
});
