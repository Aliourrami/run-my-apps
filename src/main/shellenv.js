'use strict';
// An app started from the Dock (macOS) or from the desktop's app menu (Linux) does
// not get the PATH you have in a terminal, so `npm`, `python3`, `cargo` and friends
// would not be found. This asks your login shell for its environment once, the same
// way a fresh terminal window would.
// On Windows, programs installed for the user are on the PATH every app receives,
// so the app's own environment is used as it is.

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');

// What a Linux desktop app needs to open windows and reach the desktop session. A login
// shell started from the app would not set these again, so they are passed on.
const DESKTOP_SESSION = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE',
  'XDG_CURRENT_DESKTOP', 'XDG_DATA_DIRS', 'DBUS_SESSION_BUS_ADDRESS',
];

function defaultShell(platform) {
  if (platform === 'darwin') return '/bin/zsh';
  return ['/bin/bash', '/usr/bin/bash'].find((p) => fs.existsSync(p)) || '/bin/sh';
}

function baseEnv(platform = process.platform) {
  const info = os.userInfo();
  const user = info.username;
  const env = {
    HOME: os.homedir(),
    USER: user,
    LOGNAME: user,
    // An app opened from the Dock may not have SHELL set; the account's own setting is the fallback.
    SHELL: process.env.SHELL || info.shell || defaultShell(platform),
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    TERM: 'xterm-256color',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  };
  if (platform !== 'darwin') {
    for (const key of DESKTOP_SESSION) if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function fallbackEnv(platform = process.platform) {
  if (platform === 'win32') return { ...process.env };
  const env = baseEnv(platform);
  const home = env.HOME;
  env.PATH = (platform === 'darwin'
    ? [`${home}/.local/bin`, `${home}/.cargo/bin`, '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    : [`${home}/.local/bin`, `${home}/.cargo/bin`, '/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin', '/sbin', '/snap/bin', '/home/linuxbrew/.linuxbrew/bin']
  ).join(':');
  return env;
}

/** Resolves to the environment of a fresh login shell; never rejects. */
function resolveShellEnv(timeoutMs = 8000) {
  if (process.platform === 'win32') return Promise.resolve(fallbackEnv('win32'));
  return new Promise((resolve) => {
    const env = baseEnv();
    const mark = `__RMA_${crypto.randomBytes(6).toString('hex')}__`;
    const script = `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };

    let child;
    try {
      // detached: the interactive shell gets its own session, so it cannot grab our terminal.
      child = spawn(env.SHELL, ['-ilc', script], { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    } catch {
      return finish(fallbackEnv());
    }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      finish(fallbackEnv());
    }, timeoutMs);

    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', () => finish(fallbackEnv()));
    child.on('close', () => {
      const out = Buffer.concat(chunks).toString('utf8');
      const start = out.indexOf(mark);
      const end = out.lastIndexOf(mark);
      if (start === -1 || end <= start) return finish(fallbackEnv());
      const result = {};
      for (const pair of out.slice(start + mark.length, end).split('\0')) {
        const eq = pair.indexOf('=');
        if (eq > 0) result[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      if (!result.PATH) return finish(fallbackEnv());
      for (const key of ['_', 'SHLVL', 'PWD', 'OLDPWD']) delete result[key];
      finish(result);
    });
  });
}

module.exports = { resolveShellEnv, fallbackEnv };
