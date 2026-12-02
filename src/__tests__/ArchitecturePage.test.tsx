import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ArchitecturePage from '../pages/ArchitecturePage';

describe('ArchitecturePage', () => {
  it('renders the current authority and subsystem boundaries', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter><ArchitecturePage /></MemoryRouter>
    );

    expect(html).toContain('One authority. Connected intelligence.');
    expect(html).toContain('Niblit Core');
    expect(html).toContain('SOLE AUTHORITY');
    expect(html).toContain('Cloud inference');
    expect(html).toContain('Canonical memory');
    expect(html).toContain('MemoryRuntime');
    expect(html).toContain('Lean analysis &amp; execution');
    expect(html).toContain('Native AIOS foundation');
    expect(html).toContain('Desktop Commander');
    expect(html).toContain('MCP &amp; external clients');
    expect(html).toContain('OBSERVED STATE');
    expect(html).toContain('documented architecture, configured topology and live health are separate evidence classes');
  });
});
