import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import OllamaAgenticWorkspace from '../components/OllamaAgenticWorkspace';

/** The coding view is now one full-screen unit: settings, conversation and
 * trace side by side, instead of four tabs behind a narrow rail. */
describe('coding workspace', () => {
  const html = renderToStaticMarkup(
    <OllamaAgenticWorkspace
      conversation={<div>conversation slot</div>}
      traceExtra={<div>trace slot</div>}
    />,
  );

  it('shows model, swarm and trace beside the conversation', () => {
    expect(html).toContain('MODEL &amp; RUNTIME');
    expect(html).toContain('SWARM');
    expect(html).toContain('MODEL TRACE');
    expect(html).toContain('conversation slot');
    expect(html).toContain('trace slot');
  });

  it('names no model before an endpoint has been probed', () => {
    expect(html).toContain('no model on this endpoint');
    expect(html).not.toContain('qwen3:8b');
    expect(html).toContain('Not probed yet.');
  });
});
