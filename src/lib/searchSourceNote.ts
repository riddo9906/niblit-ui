import type { InternetCapabilities, ProviderStatus } from '../services/searchApi';

interface FlatProvider {
  name: string;
  available: boolean;
  reason: string;
}

const LABELS: Record<string, string> = {
  wikipedia: 'Wikipedia',
  tavily: 'Tavily',
  tavily_news: 'Tavily News',
  exa: 'Exa',
  serper: 'Serper',
  serpex: 'SerpEx',
  serpapi: 'SerpAPI',
  brave: 'Brave Search',
  guardian: 'The Guardian',
  openalex: 'OpenAlex',
  arxiv: 'arXiv',
  grepapp: 'grep.app',
  internet_manager: 'general web search',
  'webz.io': 'webz.io',
};

function providerLabel(name: string): string {
  const key = name.trim().toLowerCase();
  return LABELS[key] ?? name.trim();
}

function collectProviders(capabilities: InternetCapabilities): FlatProvider[] {
  const out: FlatProvider[] = [];
  const seen = new Set<string>();

  const add = (provider: ProviderStatus) => {
    if (!provider || typeof provider.provider !== 'string' || !provider.provider.trim()) return;
    const nested = (provider as ProviderStatus & { providers?: ProviderStatus[] }).providers;
    if (Array.isArray(nested) && nested.length > 0) {
      nested.forEach(add);
      return;
    }
    const key = provider.provider.trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      name: provider.provider.trim(),
      available: Boolean(provider.available),
      reason: typeof provider.reason === 'string' ? provider.reason.trim() : '',
    });
  };

  (capabilities.providers ?? []).forEach(add);
  return out;
}

/**
 * Build a plain source statement from Core's real /internet/capabilities
 * answer. It never guesses a provider that Core did not report.
 */
export function buildSourceNote(
  capabilities: InternetCapabilities | null,
  capabilityError = '',
): string {
  if (!capabilities) {
    return capabilityError
      ? `Sources could not be confirmed: capability check failed (${capabilityError}).`
      : 'Sources could not be confirmed: Core capabilities have not answered yet.';
  }
  const providers = collectProviders(capabilities);
  if (providers.length === 0) {
    return 'Core reported no search providers, so no source list is available.';
  }
  const available = providers.filter((provider) => provider.available);
  const labels = Array.from(new Set(available.map((provider) => providerLabel(provider.name))));
  const blockedReasons = Array.from(
    new Set(
      providers
        .filter((provider) => !provider.available && provider.reason)
        .map((provider) => provider.reason),
    ),
  );

  if (labels.length === 0) {
    const reasonText = blockedReasons.length
      ? ` ${blockedReasons.slice(0, 4).join('; ')}${blockedReasons.length > 4 ? '; and other providers are not configured' : ''}.`
      : '';
    return `No search source is available.${reasonText} No site is searched.`;
  }

  const usedText =
    labels.length === 1 ? `${labels[0]} only` : `Sources used: ${labels.join(', ')}`;
  const reasonText = blockedReasons.length
    ? ` ${blockedReasons.slice(0, 4).join('; ')}${blockedReasons.length > 4 ? '; and other providers are not configured' : ''}.`
    : '';
  return `${usedText}.${reasonText} Other sites are not searched.`;
}
