import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import DeskPage from '../pages/DeskPage';

describe('DeskPage render', () => {
  it('renders the readiness sections without inventing data', () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <DeskPage />
      </MemoryRouter>,
    );

    expect(markup).toContain('Control desk');
    expect(markup).toContain('Runtime doctor');
    expect(markup).toContain('Architecture verification');
    expect(markup).toContain('Core services');
    expect(markup).toContain('Audit trail');
    expect(markup).toContain('Pending approvals');
    expect(markup).toContain('Bounded tasks');
    expect(markup).toContain('Provider readiness');
    expect(markup).toContain('Model inventory');
    expect(markup).toContain('MCP endpoint posture');
    expect(markup).toContain('Cloud inference');
    // Nothing is rendered as verified before a response has been observed.
    expect(markup).toContain('Not reported');
    expect(markup).not.toContain('sha256 ');
  });
});
