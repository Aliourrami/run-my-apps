// Checks the app built by `npm run package` on this system: its safety switches (fuses)
// are set, and it starts and draws its window. Used by CI after packaging.
// Run with: node scripts/smoke.mjs   (on Linux without a screen: xvfb-run -a node scripts/smoke.mjs)
import { getCurrentFuseWire, FuseV1Options, FuseState } from '@electron/fuses';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const name = process.platform === 'linux' ? 'run-my-apps' : 'Run My Apps';
const folder = path.join(root, 'dist', `${name}-${process.platform}-${process.arch}`);
const app = {
  darwin: path.join(folder, 'Run My Apps.app'),
  win32: path.join(folder, 'Run My Apps.exe'),
  linux: path.join(folder, 'run-my-apps'),
}[process.platform];
const program = process.platform === 'darwin' ? path.join(app, 'Contents', 'MacOS', 'Run My Apps') : app;

let failed = false;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};

check(fs.existsSync(program), `the app was built: ${path.relative(root, program)}`);
if (failed) process.exit(1);

const wire = await getCurrentFuseWire(app);
const expected = {
  RunAsNode: FuseState.DISABLE,
  EnableNodeOptionsEnvironmentVariable: FuseState.DISABLE,
  EnableNodeCliInspectArguments: FuseState.DISABLE,
  EnableEmbeddedAsarIntegrityValidation: FuseState.ENABLE,
  OnlyLoadAppFromAsar: FuseState.ENABLE,
};
for (const [name, state] of Object.entries(expected)) {
  check(wire[FuseV1Options[name]] === state, `fuse ${name} is ${state === FuseState.ENABLE ? 'on' : 'off'}`);
}

// RUN_MY_APPS_SMOKE_TEST makes the app start with an empty, throwaway project list and
// quit as soon as its window has loaded: 0 means the window and the tray icon came up.
const code = await new Promise((resolve) => {
  const child = spawn(program, [], {
    env: { ...process.env, RUN_MY_APPS_SMOKE_TEST: '1' },
    stdio: 'inherit',
  });
  const timer = setTimeout(() => { child.kill(); resolve('timeout'); }, 90000);
  child.on('error', (err) => { clearTimeout(timer); resolve(err.message); });
  child.on('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
});
const meaning = { 0: 'window and tray icon came up', 2: 'the tray icon is missing', 3: 'the window never loaded' };
check(code === 0, `the app starts (exit ${code}: ${meaning[code] || 'it did not start properly'})`);

process.exit(failed ? 1 : 0);
