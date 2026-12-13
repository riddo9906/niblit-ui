import { recordLastRead } from './lastRead';
import type { McsClient } from './client';
import type { McsReadResult, McsTimeframe } from './types';

/**
 * Ask the service for one view and remember the request.
 *
 * Every way into the desk (the Read view button, a near-match chip, the first
 * load) goes through this function, so the last-asked symbol is always the one
 * the matching page restores.
 */
export async function loadView(client: McsClient, symbol: string, timeframe: McsTimeframe): Promise<McsReadResult> {
  // Case is preserved: a Niblit symbol can end in a lowercase unit letter.
  const normalized = symbol.trim();
  const result = await client.read(normalized, timeframe);
  recordLastRead({ symbol: normalized, timeframe });
  return result;
}
