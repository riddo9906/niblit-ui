import { readPreferences } from '../lib/preferences';
import { desktopBinding } from '../runtimeBinding';
// The default origins are generated from the one runtime descriptor
// (config/runtime.r23.json). Do not type a port here.
import { CLOUD_ORIGIN, CORE_ORIGIN, MCS_BASE_URL } from './runtime.generated';

const trimSlash = (value: string) => value.replace(/\/+$/, '');

/** Hosts whose loopback really is this machine. Any other host is a remote client. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1', 'tauri.localhost'];

/** CLOUD_BASE_URL is always a SERVER ROOT (no /v1 suffix). */
const normalizeCloudRoot = (value: string) => {
  let root = trimSlash(value);
  while (/\/v1$/i.test(root)) {
    root = root.slice(0, -3);
  }
  return root;
};

/**
 * A page served over HTTPS from a non-loopback host is the Android mirror or a
 * tailnet browser. It reached this frontend through a proxy that forwards the
 * Core and Cloud paths, and its own loopback is the *phone* — an absolute
 * http://127.0.0.1 address can never reach the desktop. Resolve against the
 * page origin instead of guessing.
 */
export function proxyOrigin(): string {
  if (typeof window === 'undefined' || !window.location) return '';
  const { protocol, hostname, origin } = window.location;
  if (protocol !== 'https:' || !hostname || LOOPBACK_HOSTS.includes(hostname)) return '';
  return origin;
}

/**
 * An operator may point a remote client at a dedicated https Core/Cloud. Only
 * that explicit remote origin may replace the proxy; a loopback default may
 * not, because on a remote client it addresses the client itself.
 */
function configuredRemote(value: string | undefined): string {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return '';
    if (LOOPBACK_HOSTS.includes(url.hostname)) return '';
    if (url.username || url.password || url.search || url.hash) return '';
    if (url.pathname !== '/' && url.pathname !== '') return '';
    return url.origin;
  } catch {
    return '';
  }
}

export function getApiBaseUrl(): string {
  const bound = desktopBinding();
  if (bound?.core_url) return trimSlash(bound.core_url);
  const preferred = readPreferences().coreUrl;
  return trimSlash(configuredRemote(preferred) || proxyOrigin() || preferred || CORE_ORIGIN);
}

export function getCloudBaseUrl(): string {
  const bound = desktopBinding();
  // A binding without a cloud origin (the Android mirror, unless the operator
  // configured one) reports Cloud as unconfigured instead of dialling loopback.
  if (bound) return bound.cloud_url ? normalizeCloudRoot(bound.cloud_url) : '';
  const proxy = proxyOrigin();
  if (proxy) return normalizeCloudRoot(proxy);
  return normalizeCloudRoot(import.meta.env.VITE_NIBLIT_CLOUD_URL || CLOUD_ORIGIN);
}

export const API_BASE_URL = getApiBaseUrl();
export const CLOUD_BASE_URL = getCloudBaseUrl();
export const CLOUD_BASE_URL_CONFIGURED = Boolean(CLOUD_BASE_URL);
export const USE_DEMO_CONNECTOR = import.meta.env.VITE_NIBLIT_USE_DEMO === '1';

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalized}`;
}

export function cloudUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${getCloudBaseUrl()}${normalized}`;
}

/**
 * Market Cognition System base (…/mcs). The default comes from the MCS
 * declaration in the runtime descriptor. A remote page (the phone mirror)
 * reaches MCS through its own origin instead. An operator can override either
 * with VITE_NIBLIT_MCS_URL — for example at a dev server that proxies the MCS
 * routes, when a local MCS refuses the page's origin. `path` is the route below
 * the base: mcsUrl('/view').
 */
export function getMcsBaseUrl(): string {
  const override = (import.meta.env.VITE_NIBLIT_MCS_URL || '').trim();
  if (override) return trimSlash(override);
  // A remote page (the phone mirror) reaches MCS through its own origin. A
  // loopback page uses the local service.
  const proxy = proxyOrigin();
  if (proxy) return `${trimSlash(proxy)}/mcs`;
  return MCS_BASE_URL;
}

export function mcsUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${getMcsBaseUrl()}${normalized}`;
}
