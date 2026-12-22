import type { RegionDeclaration, RegionRole } from './types';

/**
 * The regions Phase 0 measures. This table is the only declared list: it maps a
 * name to a live element's CSS selector. It holds no coordinates.
 *
 * `open_tab` points at the active navigation item, so the footprint of a tab
 * exists only while that tab is open. A closed tab has no element, so it cannot
 * become a room.
 */
export const DECLARED_REGIONS: RegionDeclaration[] = [
  { id: 'shell', label: 'Application shell', role: 'shell', selector: '.app-shell' },
  { id: 'header', label: 'Header bar', role: 'chrome', selector: '.header-bar' },
  { id: 'rail', label: 'Navigation rail', role: 'rail', selector: '.side-nav' },
  { id: 'open_tab', label: 'Open workspace tab', role: 'tab', selector: '.nav-item--active' },
  { id: 'content', label: 'Workspace content', role: 'content', selector: '.workspace' },
  { id: 'inspector', label: 'System inspector panel', role: 'panel', selector: '.context-panel--inspector' },
  { id: 'footer', label: 'Status bar', role: 'chrome', selector: '.status-bar' },
];

/** Roles the character can stand in and walk between. */
export const WALKABLE_ROLES: ReadonlySet<RegionRole> = new Set<RegionRole>(['rail', 'content', 'panel']);
