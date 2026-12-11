'use strict';
// A Mac app started from the Dock does not get the PATH you have in Terminal,
// so `npm`, `python3`, `cargo` and friends would not be found. This asks your
// login shell for its environment once, the same way a fresh Terminal window would.

const { spawn } = require('child_process');
const crypto = require('crypto');
const os = require('os');

function baseEnv() {
  const info = os.userInfo();
  const user = info.username;
  return {
    HOME: os.homedir(),
    USER: user,
    LOGNAME: user,
    // An app opened from the Dock may not have SHELL set; the account's own setting is the fallback.
    SHELL: process.env.SHELL || info.shell || '/bin/zsh',
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    TERM: 'xterm-256color',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  };
}

function fallbackEnv() {
  const env = baseEnv();
  env.PATH = [
    `${env.HOME}/.local/bin`, `${env.HOME}/.cargo/bin`,
    '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin',
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ].join(':');
  return env;
}

/** Resolves to the environment of a fresh login shell; never rejects. */
function resolveShellEnv(timeoutMs = 8000) {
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
