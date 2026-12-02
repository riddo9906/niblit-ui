/**
 * Workspace glyphs. One map keyed by the icon id Core's registry supplies;
 * an unknown icon falls back to a neutral tile mark rather than breaking the
 * launcher. Strokes use currentColor so the tile controls the tone.
 */
const paths: Record<string, string[]> = {
  chat: ['M3 4.5h10v7H6.5L4 13.5V4.5Z', 'M5.5 7h5'],
  browser: ['M2.5 4.5h11v8h-11z', 'M2.5 6.8h11', 'M4 5.6h.9M5.6 5.6h.9'],
  search: ['M7.2 2.8a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8Z', 'M10.4 10.4 13.5 13.5'],
  research: ['M3 2.5h6.5L12 5v8.5H3z', 'M9.2 2.6V5H12', 'M4.8 7.2h5.4M4.8 9.2h4'],
  learning: ['M2.5 5.2 8 2.5l5.5 2.7L8 7.9z', 'M4.6 6.6v3.6c0 .9 1.5 1.7 3.4 1.7s3.4-.8 3.4-1.7V6.6'],
  memory: ['M4 3.2h8v9.6H4z', 'M6 3.2v9.6M10 3.2v9.6', 'M2.2 5.6h1.8M2.2 10.4h1.8M12 5.6h1.8M12 10.4h1.8'],
  business: ['M2.5 5.5h11v7.5h-11z', 'M6 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5', 'M2.5 8.5h11'],
  planning: ['M2.5 3.5h11v9h-11z', 'M2.5 6.2h11', 'M5 2.2v2.4M11 2.2v2.4', 'M4.7 8.5h2v2h-2z'],
  construction: ['M2.4 12.6h11.2', 'M4 12.6V6.4l4-2.9 4 2.9v6.2', 'M6.6 12.6V9.2h2.8v3.4'],
  code: ['M5.6 5 3 8l2.6 3', 'M10.4 5 13 8l-2.6 3', 'M8.8 4.2 7.2 11.8'],
  architecture: ['M2.6 12.4h10.8', 'M8 2.6 13.4 6.6H2.6z', 'M4.6 6.6v5.8M11.4 6.6v5.8'],
  creativity: ['M8 2.6a3.6 3.6 0 0 1 2.2 6.4V11H5.8V9A3.6 3.6 0 0 1 8 2.6Z', 'M6.4 12.8h3.2'],
  market: ['M2.4 12.4h11.2', 'M4.2 12.4V8.2M7.2 12.4V5.4M10.2 12.4V7M12.6 12.4V3.6'],
  execution: ['M4 2.6 12 8l-8 5.4z'],
  command: ['M3.2 4.4 6.4 8l-3.2 3.6', 'M8.4 11.8h4.4'],
  control: ['M8 2.6v3M8 10.4v3', 'M2.6 8h3M10.4 8h3', 'M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8Z'],
  desktop: ['M2.4 3.2h11.2v7.4H2.4z', 'M5.4 13.2h5.2M8 10.6v2.6'],
  files: ['M2.6 4.2h4l1.4 1.6h5.4v7H2.6z'],
  system: ['M2.6 3.4h4.2v4.2H2.6zM9.2 3.4h4.2v4.2H9.2zM2.6 9.4h4.2v3.2H2.6zM9.2 9.4h4.2v3.2H9.2z'],
  models: ['M8 2.8 12.6 5.4v5.2L8 13.2 3.4 10.6V5.4z', 'M8 8v5.2M3.6 5.5 8 8l4.4-2.5'],
  activity: ['M2.4 8h2.4l1.6-4 2.6 8 1.7-4h3'],
  settings: ['M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8Z', 'M8 2.4v1.6M8 12v1.6M2.4 8H4M12 8h1.6M4 4l1.1 1.1M10.9 10.9 12 12M12 4l-1.1 1.1M5.1 10.9 4 12'],
};

export default function WorkspaceIcon({ icon, size = 24 }: { icon: string; size?: number }) {
  const glyph = paths[icon] ?? paths.system;
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      {glyph.map((d, index) => (
        <path key={index} d={d} fill="none" stroke="currentColor" strokeWidth="1.4"
              strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}
