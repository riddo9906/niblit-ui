import { describe, it, expect } from 'vitest';
import { API_BASE_URL, CLOUD_BASE_URL, apiUrl, cloudUrl } from '../config/api';

describe('api config', () => {
  it('defaults API_BASE_URL to 8801', () => {
    expect(API_BASE_URL).toBe('http://127.0.0.1:8801');
  });

  it('defaults CLOUD_BASE_URL to 8791', () => {
    expect(CLOUD_BASE_URL).toBe('http://127.0.0.1:8791');
  });

  it('apiUrl normalizes paths', () => {
    expect(apiUrl('/health')).toBe('http://127.0.0.1:8801/health');
    expect(apiUrl('health')).toBe('http://127.0.0.1:8801/health');
  });

  it('cloudUrl normalizes paths', () => {
    expect(cloudUrl('/v1/models')).toBe('http://127.0.0.1:8791/v1/models');
    expect(cloudUrl('v1/chat/completions')).toBe('http://127.0.0.1:8791/v1/chat/completions');
  });
});

describe('cloud base /v1 normalization (no doubled prefix)', () => {
  it('never emits /v1/v1 from a root base', () => {
    const url = cloudUrl('/v1/models');
    expect(url).not.toContain('/v1/v1');
    expect(url.endsWith('/v1/models')).toBe(true);
  });
});
