#!/usr/bin/env node
/**
 * MOCK MCS SERVICE — NOT THE REAL MARKET COGNITION SYSTEM.
 *
 * The real MCS routes are not running on 8791 yet; they live in an unbuilt
 * worktree. This file serves the documented contract so the desk can be built
 * and proved. It performs no market work: it returns fixed, synthetic view
 * documents and refuses the cases the contract names.
 *
 * Run: node tools/mcs-mock-server.mjs
 * Port: MCS_MOCK_PORT (default 8891)
 *
 * Symbols with a scripted answer:
 *   FORMING   -> mcs_refuses_forming_bar
 *   NOINVAL   -> mcs_refuses_no_invalidation
 *   UNKNOWN, or a blank symbol -> symbol_unavailable with near_matches
 *   NULLPRICE -> a view whose prices are null (proves the "— none" rule)
 *   STALE     -> a view whose closed bar is five days old
 *   anything else -> a full view document
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.MCS_MOCK_PORT || 8891);
const HOST = '127.0.0.1';
const NEAR_MATCHES = ['BTCUSDm', 'XAUUSDm', 'EURUSDm'];

const SYMBOLS = ['BTCUSDm', 'XAUUSDm', 'EURUSDm', 'GBPUSDm', 'NAS100m', 'ETHUSDm'];

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Niblit-Desktop-Instance',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function barClose(timeframe) {
  // The real service names its timeframes with wire tokens (5m, 15m, 1h, 4h, 1d).
  const minutes = { '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 }[timeframe] || 60;
  const span = minutes * 60;
  return Math.floor(Date.now() / 1000 / span) * span - span;
}

function fullView(symbol, timeframe, overrides = {}) {
  return {
    trace_id: `mock-${symbol}-${timeframe}-0001`,
    symbol,
    timeframe,
    as_of_bar_close: barClose(timeframe),
    structure: {
      trend: 'up',
      zone_high: 43210.5,
      zone_low: 42804.25,
      swings: [
        { kind: 'low', price: 42804.25, at: barClose(timeframe) - 900 },
        { kind: 'high', price: 43210.5, at: barClose(timeframe) - 1800 },
      ],
    },
    momentum: {
      rsi14: 61.4,
      regime: 'trending',
      divergence: {
        name: 'lower high into resistance',
        direction: 'bearish',
        bars: 3,
        reason: 'Price printed a higher high while RSI14 printed a lower high across three closed bars.',
      },
    },
    patterns: [
      {
        name: 'extension from the zone',
        bars: 2,
        direction: 'up',
        reason: 'Two closed bars held above the zone high and closed above their own open.',
      },
    ],
    sequence: { kind: 'pullback then continuation', direction: 'up', complete: true },
    view:
      'Price is holding above the prior zone high after a shallow pullback. The trend reads up and the pullback sequence is complete. Momentum is positive but shows a bearish divergence, so the next bar decides whether the extension continues or fails back into the zone.',
    confirmation: 'A close above the zone high of 43210.5 with RSI14 still above 55.',
    invalidation: {
      price: 42804.25,
      kind: 'close below zone low',
      reason: 'A close below the zone low removes the structure this view rests on.',
    },
    contributors: [
      { source: 'structure', evidence: 'Zone high and zone low taken from the last two closed swing points.' },
      { source: 'momentum', evidence: 'RSI14 read on the same closed bars as the structure.' },
    ],
    confidence: { band: 'medium', why: 'Structure and momentum agree on direction; the divergence lowers the band.' },
    summary: {
      version: 'mcs.summary.v1',
      refused: false,
      model: 'llama.cpp/default',
      prompt_tokens: 1625,
      completion_tokens: 135,
      text:
        'Price is holding above the prior zone high after a shallow pullback. The trend reads up and the pullback sequence is complete. Momentum is positive but shows a bearish divergence, so the next bar decides whether the extension continues or fails back into the zone.',
    },
    ...overrides,
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  console.log(`${req.method} ${url.pathname}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Niblit-Desktop-Instance',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/mcs/health') {
    json(res, 200, { service: 'niblit-cloud-mcs', status: 'ok', mock: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/trading/market/symbols') {
    json(res, 200, { symbols: SYMBOLS, mock: true });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/mcs/view') {
    const body = await readBody(req);
    const symbol = String(body.symbol || '').trim();
    const timeframe = String(body.timeframe || '1h').trim().toLowerCase();
    const key = symbol.toUpperCase();

    if (!symbol || key === 'UNKNOWN' || key === 'XXXX') {
      // Same shape as the real service: the code in `error`, the name and the
      // near matches in `detail`.
      json(res, 404, {
        error: 'symbol_unavailable',
        detail: `${symbol || '(blank)'} (near matches: ${NEAR_MATCHES.join(', ')})`,
      });
      return;
    }
    if (key === 'FORMING') {
      json(res, 409, {
        code: 'mcs_refuses_forming_bar',
        reason: 'The newest bar is still forming. A view is read from a closed bar only.',
      });
      return;
    }
    if (key === 'NOINVAL') {
      json(res, 422, {
        code: 'mcs_refuses_no_invalidation',
        reason: 'No price level would end this idea, so no view is reported.',
      });
      return;
    }
    if (key === 'NULLPRICE') {
      json(res, 200, fullView(symbol, timeframe, {
        structure: { trend: 'unclear', zone_high: null, zone_low: null, swings: [] },
        invalidation: { price: null, kind: 'unknown', reason: 'The service did not report a level.' },
        momentum: { rsi14: null, regime: 'unclear', divergence: null },
        patterns: [],
        confidence: { band: 'low', why: 'Structure and invalidation are missing from this read.' },
        model: null,
      }));
      return;
    }
    if (key === 'STALE') {
      json(res, 200, fullView(symbol, timeframe, { as_of_bar_close: barClose(timeframe) - 5 * 86400 }));
      return;
    }
    if (key === 'REFUSEDSUMMARY') {
      json(res, 200, fullView(symbol, timeframe, {
        summary: {
          version: 'mcs.summary.v1',
          refused: true,
          model: 'llama.cpp/default',
          prompt_tokens: 1601,
          completion_tokens: 0,
          text: '',
          refusal: 'the model named a price objective, which the contract forbids',
        },
      }));
      return;
    }
    json(res, 200, fullView(symbol, timeframe));
    return;
  }

  json(res, 404, { code: 'not_found', reason: `The mock serves no route for ${req.method} ${url.pathname}.` });
});

server.listen(PORT, HOST, () => {
  console.log(`MOCK MCS service on http://${HOST}:${PORT} (not the real service)`);
});
