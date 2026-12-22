import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSourceNote } from '../lib/searchSourceNote';
import type { InternetCapabilities } from '../services/searchApi';

const pageSource = readFileSync(
  fileURLToPath(new URL('../pages/SearchPage.tsx', import.meta.url)),
  'utf8',
);

describe('search source note', () => {
  it('uses the real capability answer for Wikipedia and missing web keys', () => {
    const capabilities = {
      contract: 'niblit.internet/1',
      cloud: {},
      lean: {},
      providers: [
        { provider: 'wikipedia', available: true },
        {
          provider: 'category_web',
          available: false,
          reason: 'no provider in this category is configured',
          providers: [
            { provider: 'tavily', available: false, reason: 'TAVILY_API_KEY is not set' },
            { provider: 'serper', available: false, reason: 'SERPER_API_KEY is not set' },
          ],
        },
        {
          provider: 'internet_manager',
          available: false,
          reason: 'no SERPEX_API_KEY or SERPAPI_API_KEY configured',
        },
      ],
    } as unknown as InternetCapabilities;

    const note = buildSourceNote(capabilities);
    expect(note).toMatch(/^Wikipedia only\./);
    expect(note).toContain('TAVILY_API_KEY is not set');
    expect(note).toContain('no SERPEX_API_KEY or SERPAPI_API_KEY configured');
    expect(note).toContain('Other sites are not searched.');
  });

  it('lists every available provider instead of guessing', () => {
    const capabilities = {
      contract: 'niblit.internet/1',
      cloud: {},
      lean: {},
      providers: [
        { provider: 'wikipedia', available: true },
        {
          provider: 'category_code',
          available: true,
          providers: [{ provider: 'grepapp', available: true }],
        },
        {
          provider: 'category_papers',
          available: true,
          providers: [
            { provider: 'openalex', available: true },
            { provider: 'arxiv', available: true },
          ],
        },
      ],
    } as unknown as InternetCapabilities;

    const note = buildSourceNote(capabilities);
    expect(note).toContain('Sources used: Wikipedia, grep.app, OpenAlex, arXiv.');
  });

  it('does not guess when capabilities failed or providers are absent', () => {
    expect(buildSourceNote(null, 'HTTP 503')).toBe(
      'Sources could not be confirmed: capability check failed (HTTP 503).',
    );
    expect(buildSourceNote(null)).toContain('have not answered yet');
    expect(
      buildSourceNote({
        contract: 'niblit.internet/1', cloud: {}, lean: {}, providers: [],
      } as unknown as InternetCapabilities),
    ).toBe('Core reported no search providers, so no source list is available.');
  });

  it('shows the note when results are empty or partial', () => {
    expect(pageSource).toContain("import { buildSourceNote } from '../lib/searchSourceNote'");
    expect(pageSource).toContain('data-testid="search-source-note"');
    expect(pageSource).toContain('result!.results.length === 0 || resultIsPartial');
  });
});
