#!/usr/bin/env node
/**
 * Phase 0 parity test, end to end.
 *
 * 1. Starts the real Vite dev server for this repo.
 * 2. Opens /spatial in headless Chrome or Edge.
 * 3. Measures every declared region again in the page with its own
 *    getBoundingClientRect() call.
 * 4. Compares those rects with the footprints the page generated.
 *
 * It fails when a coordinate differs. It never reads a saved map.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SPATIAL_PARITY_PORT || 5199);
const CDP_PORT = Number(process.env.SPATIAL_PARITY_CDP_PORT || 9333);
const PAGE_URL = `http://127.0.0.1:${PORT}/spatial`;
const PX_TOLERANCE = 0.5;
const M_TOLERANCE = 0.01;

const browsers = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((candidate) => existsSync(candidate));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForUrl(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`${label} did not answer at ${url} (${lastError})`);
}

function killTree(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  child.kill('SIGTERM');
}

function connectCdp(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let nextId = 0;
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('CDP WebSocket failed'));
  });
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const handler = message.id ? pending.get(message.id) : undefined;
    if (!handler) return;
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = (nextId += 1);
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return { opened, send, close: () => socket.close() };
}

async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      `${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`.trim(),
    );
  }
  return result.result.value;
}

/** Runs inside the page. Measures the live DOM on its own. */
const PROBE = `(() => {
  const api = window.__NIBLIT_SPATIAL__;
  if (!api || !api.descriptor || !api.plan) return { ready: false };
  const shell = document.querySelector('.app-shell');
  if (!shell) return { ready: false };
  const shellBox = shell.getBoundingClientRect();
  const live = {};
  for (const region of api.descriptor.regions) {
    const el = document.querySelector(region.selector);
    if (!el) { live[region.id] = null; continue; }
    const box = el.getBoundingClientRect();
    live[region.id] = {
      x: Math.round((box.left - shellBox.left) * 100) / 100,
      y: Math.round((box.top - shellBox.top) * 100) / 100,
      w: Math.round(box.width * 100) / 100,
      h: Math.round(box.height * 100) / 100,
      visible: box.width > 0 && box.height > 0,
    };
  }
  return {
    ready: true,
    descriptor: api.descriptor,
    footprints: api.plan.footprints,
    doors: api.plan.doors,
    rooms: api.plan.rooms.map((room) => room.region_id),
    terminal: api.plan.terminal,
    inPageParity: api.parity,
    activeTabs: Array.from(document.querySelectorAll('.nav-item--active')).map((el) => (el.textContent || '').trim()),
    navItemCount: document.querySelectorAll('.nav-item').length,
    live,
    shellBox: { left: shellBox.left, top: shellBox.top, width: shellBox.width, height: shellBox.height },
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
})()`;

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function compare(snapshot) {
  const issues = [];
  const ppm = snapshot.descriptor.pixels_per_metre;
  const rows = [];

  for (const footprint of snapshot.footprints) {
    const live = snapshot.live[footprint.region_id];
    if (!live || !live.visible) {
      issues.push(`${footprint.region_id}: footprint has no live box to compare with`);
      continue;
    }
    const deltas = {};
    for (const key of ['x', 'y', 'w', 'h']) {
      const deltaPx = Math.abs(footprint.pixels[key] - live[key]);
      const expectedMetres = live[key] / ppm;
      const deltaM = Math.abs(footprint.metres[key] - expectedMetres);
      deltas[key] = { deltaPx, deltaM };
      if (deltaPx > PX_TOLERANCE) {
        issues.push(
          `${footprint.region_id}: pixel ${key} generated ${footprint.pixels[key]} but measured ${live[key]} (Δ${deltaPx.toFixed(2)} px)`,
        );
      }
      if (deltaM > M_TOLERANCE) {
        issues.push(
          `${footprint.region_id}: metre ${key} generated ${footprint.metres[key].toFixed(3)} but measured ${expectedMetres.toFixed(3)} (Δ${deltaM.toFixed(3)} m)`,
        );
      }
    }
    const scaleError = Math.abs(footprint.metres.w * ppm - footprint.pixels.w);
    if (scaleError > 0.05) {
      issues.push(`${footprint.region_id}: scale is not uniform (w·ppm vs px differ by ${scaleError.toFixed(2)})`);
    }
    rows.push({ footprint, live, deltas });
  }

  for (const region of snapshot.descriptor.regions) {
    const live = snapshot.live[region.id];
    const hasFootprint = snapshot.footprints.some((item) => item.region_id === region.id);
    if (live && live.visible && !hasFootprint) {
      issues.push(`${region.id}: measured element has no footprint`);
    }
    if ((!live || !live.visible) && hasFootprint) {
      issues.push(`${region.id}: footprint exists without a measured element`);
    }
    if (Boolean(region.present) !== Boolean(live && live.visible)) {
      issues.push(`${region.id}: presence recorded as ${region.present} but the live element says ${Boolean(live && live.visible)}`);
    }
  }

  const tabFootprints = snapshot.footprints.filter((item) => item.role === 'tab');
  if (tabFootprints.length !== snapshot.activeTabs.length) {
    issues.push(
      `${snapshot.activeTabs.length} open tab(s) measured but ${tabFootprints.length} tab footprint(s); a closed tab must not make a room`,
    );
  }
  if (snapshot.rooms.length < 2) issues.push(`only ${snapshot.rooms.length} walkable room(s) measured`);

  return { issues, rows, ppm };
}

async function main() {
  if (!browsers.length) throw new Error('No Chrome or Edge found to drive');
  const browserPath = browsers[0];
  const profile = mkdtempSync(path.join(tmpdir(), 'niblit-spatial-'));
  let vite;
  let browser;
  let cdp;
  let stopping = false;

  try {
    vite = spawn(
      process.execPath,
      [path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
      { cwd: repoRoot, stdio: 'ignore' },
    );
    vite.on('exit', (code) => {
      if (!stopping && code !== null && code !== 0) console.error(`vite exited with code ${code}`);
    });
    await waitForUrl(PAGE_URL, 60000, 'dev server');
    console.log(`dev server   ${PAGE_URL}`);

    browser = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--window-size=1600,1000',
        `--user-data-dir=${profile}`,
        `--remote-debugging-port=${CDP_PORT}`,
        PAGE_URL,
      ],
      { stdio: 'ignore' },
    );
    await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'browser debugging endpoint');

    let target;
    const targetDeadline = Date.now() + 30000;
    while (!target && Date.now() < targetDeadline) {
      const targets = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
      target = targets.find((item) => item.type === 'page' && item.url.includes('/spatial'));
      if (!target) await sleep(300);
    }
    if (!target) throw new Error('the /spatial page target did not appear');
    console.log(`browser      ${path.basename(browserPath)} at 1600x1000`);

    cdp = connectCdp(target.webSocketDebuggerUrl);
    await cdp.opened;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    let snapshot = null;
    const readyDeadline = Date.now() + 60000;
    while (Date.now() < readyDeadline) {
      snapshot = await evaluate(cdp.send, PROBE);
      if (snapshot && snapshot.ready) break;
      await sleep(500);
    }
    if (!snapshot || !snapshot.ready) {
      throw new Error('the page never published window.__NIBLIT_SPATIAL__ (descriptor not measured)');
    }

    const descriptor = snapshot.descriptor;
    const ppm = descriptor.pixels_per_metre;
    console.log(`measured at  ${descriptor.captured_at}  viewport ${descriptor.viewport.width}x${descriptor.viewport.height}  scale ${ppm} px/m`);
    console.log(`origin       shell top-left at page ${descriptor.origin.x}, ${descriptor.origin.y}  (probe shell ${snapshot.shellBox.left}, ${snapshot.shellBox.top})`);
    console.log(
      `regions      ${descriptor.regions.length} declared, ${descriptor.regions.filter((r) => r.present).length} measured, ${snapshot.footprints.length} footprints, ${snapshot.rooms.length} rooms, ${snapshot.doors.length} doors`,
    );
    console.log(`tabs         ${snapshot.activeTabs.length} open, ${snapshot.navItemCount} nav items in the rail`);
    console.log(`terminal     room ${snapshot.terminal.room_id} at ${snapshot.terminal.x.toFixed(2)}, ${snapshot.terminal.y.toFixed(2)} m`);
    console.log('');

    const { issues, rows } = compare(snapshot);

    console.log(
      `${pad('region', 12)}${pad('measured px (x,y,w,h)', 30)}${pad('footprint px', 26)}${pad('metres', 30)}max Δ`,
    );
    console.log('-'.repeat(108));
    for (const { footprint, live, deltas } of rows) {
      const maxPx = Math.max(deltas.x.deltaPx, deltas.y.deltaPx, deltas.w.deltaPx, deltas.h.deltaPx);
      const maxM = Math.max(deltas.x.deltaM, deltas.y.deltaM, deltas.w.deltaM, deltas.h.deltaM);
      console.log(
        pad(footprint.region_id, 12) +
          pad(`${live.x},${live.y},${live.w},${live.h}`, 30) +
          pad(`${footprint.pixels.x},${footprint.pixels.y},${footprint.pixels.w},${footprint.pixels.h}`, 26) +
          pad(
            `${footprint.metres.x.toFixed(2)},${footprint.metres.y.toFixed(2)},${footprint.metres.w.toFixed(2)},${footprint.metres.h.toFixed(2)}`,
            30,
          ) +
          `${maxPx.toFixed(2)} px / ${maxM.toFixed(4)} m`,
      );
    }
    console.log('-'.repeat(108));
    console.log('');
    console.log(`doors        ${snapshot.doors.map((door) => `${door.id}@${door.axis}=${door.edge.toFixed(2)}`).join(', ') || 'none'}`);
    console.log(`in-page parity check: ${snapshot.inPageParity?.ok ? 'PASS' : 'FAIL'}`);
    if (!snapshot.inPageParity?.ok) {
      for (const issue of snapshot.inPageParity?.issues ?? []) console.log(`  - ${issue}`);
    }
    console.log('');

    const artifacts = path.join(repoRoot, 'artifacts', 'spatial');
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(path.join(artifacts, 'floor-plan-descriptor.json'), `${JSON.stringify(descriptor, null, 2)}\n`);

    if (process.env.SPATIAL_PARITY_SCREENSHOT) {
      // Visual check only: drop the launch overlay so the plan is visible.
      await evaluate(cdp.send, `(() => { document.querySelector('.boot-overlay')?.remove(); return true; })()`);
      await sleep(400);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(process.env.SPATIAL_PARITY_SCREENSHOT, Buffer.from(shot.data, 'base64'));
      console.log(`screenshot   ${process.env.SPATIAL_PARITY_SCREENSHOT}`);
    }

    if (issues.length) {
      console.log(`PARITY FAIL — ${issues.length} mismatch(es) between generated footprints and measured rects:`);
      for (const issue of issues) console.log(`  - ${issue}`);
      process.exitCode = 1;
      return;
    }
    console.log(`PARITY PASS — all ${rows.length} footprints match the live measured rects (tolerance ${PX_TOLERANCE} px / ${M_TOLERANCE} m).`);
    console.log(`wrote ${path.join(artifacts, 'floor-plan-descriptor.json')}`);
  } finally {
    stopping = true;
    cdp?.close();
    killTree(browser);
    killTree(vite);
    await sleep(300);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* the browser may still hold a file; the temp profile is not important */
    }
  }
}

main().catch((error) => {
  console.error(`PARITY FAIL — ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
