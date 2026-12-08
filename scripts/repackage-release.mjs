#!/usr/bin/env node
/**
 * Repackage the Niblit desktop release and stage it for the Cloud acceptance
 * tests.
 *
 *   node scripts/repackage-release.mjs               # npm run release:repackage
 *   node scripts/repackage-release.mjs --stage-only  # npm run release:stage
 *
 * Full flow: build the frontend, rebuild the Tauri release binary, copy it
 * into the staging directory, regenerate RELEASE-MANIFEST.json.
 * --stage-only skips the frontend and cargo steps and only re-stages the
 * existing release build.
 *
 * This file never writes the manifest: both paths end in
 * integrations/freebuff/scripts/stage_release_manifest.py, which owns the
 * encoding and the size/sha256 values.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stageOnly = process.argv.includes('--stage-only');

const RELEASE_DIR = 'D:\\NiblitAIOS\\integrations\\freebuff\\build-artifacts\\repackaged-release';
const TARGET_DIR = 'D:\\NiblitAIOS\\integrations\\freebuff\\build-artifacts\\phase6-tauri-target';
const STAGE_SCRIPT = 'D:\\NiblitAIOS\\integrations\\freebuff\\scripts\\stage_release_manifest.py';
const EXE_NAME = 'niblit-ui.exe';

const env = { ...process.env, CARGO_TARGET_DIR: TARGET_DIR };
const srcTauri = path.join(root, 'src-tauri');

const run = (label, command, commandArgs, cwd = root) => {
  console.log(`[repackage] ${label}: ${path.basename(command)} ${commandArgs.join(' ')}`);
  const result = spawnSync(command, commandArgs, { cwd, env, stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`[repackage] ${label} failed with exit ${result.status}`);
    process.exit(result.status ?? 1);
  }
};

if (!stageOnly) {
  run('frontend build', process.execPath, [path.join(root, 'scripts/scoped-build.mjs')]);
  run('cargo clean', 'cargo', ['clean', '-p', 'niblit-ui', '--release'], srcTauri);
  run('cargo release build', 'cargo',
    ['build', '--release', '--offline', '--locked', '--features', 'custom-protocol'], srcTauri);
}

fs.mkdirSync(RELEASE_DIR, { recursive: true });
const builtExe = path.join(TARGET_DIR, 'release', EXE_NAME);
const stagedExe = path.join(RELEASE_DIR, EXE_NAME);

if (!fs.existsSync(builtExe)) {
  console.error(`[repackage] built exe not found: ${builtExe}`);
  process.exit(1);
}

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (fs.existsSync(stagedExe) && digest(stagedExe) === digest(builtExe)) {
  console.log(`[repackage] staged exe already current: ${stagedExe}`);
} else {
  // Windows refuses to replace a binary that is still running, and antivirus or
  // a concurrent scan can hold the destination briefly. Retry, then fail with
  // an actionable message instead of a raw EBUSY stack trace.
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      fs.copyFileSync(builtExe, stagedExe);
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt === 5) break;
      console.log(`[repackage] staged exe is locked (${error.code}), retry ${attempt}/4`);
      sleep(500);
    }
  }
  if (lastError) {
    console.error(
      `[repackage] could not stage ${stagedExe}: ${lastError.code}. ` +
      'Close the running Niblit UI (it locks the staged exe) and re-run.'
    );
    process.exit(1);
  }
  console.log(`[repackage] staged ${stagedExe}`);
}

run('stage manifest', process.env.NIBLIT_PYTHON || 'python', [
  STAGE_SCRIPT,
  '--release-dir', RELEASE_DIR,
  '--source-tree', root,
]);

console.log(`[repackage] release ready: ${RELEASE_DIR}`);
