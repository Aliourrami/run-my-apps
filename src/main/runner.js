'use strict';
// Starts and stops the parts of a project, keeps their output, and reports
// state changes. Stop takes down the whole tree (npm -> node -> child servers),
// not just the shell: on macOS and Linux each command runs in its own process
// group, and on Windows the tree is ended with taskkill.

const { spawn, execFile, execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');
const fs = require('fs');
const net = require('net');
const path = require('path');

const LOG_LIMIT = 600000; // characters of output kept per part
const FLUSH_MS = 60;
const STOP_GRACE_MS = 6000;
const DOCKER_GRACE_MS = 25000;

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s"'<>)\]]*)?/i;

const NOTE_COLORS = { info: '36', ok: '32', warn: '33', error: '31' };

const WINDOWS = process.platform === 'win32';

/** A program that ships with Windows, by its full path so that nothing on PATH can stand in for it. */
function windowsTool(name) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
}

/** The first of `paths` that exists. */
function firstExisting(paths) {
  return paths.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

/**
 * How one command line is started. macOS and Linux use the login shell from the
 * environment (zsh, bash...). Windows uses cmd.exe, which understands `&&` and the
 * commands that READMEs and recipes give for Windows.
 */
function shellCommand(command, env) {
  if (WINDOWS) {
    // The same form Node uses for `shell: true`: /s strips the outer quotes and keeps the rest as typed.
    return {
      file: windowsTool('cmd.exe'),
      args: ['/d', '/s', '/c', `"${command}"`],
      options: { windowsVerbatimArguments: true, windowsHide: true },
    };
  }
  const fallback = process.platform === 'darwin' ? '/bin/zsh' : (firstExisting(['/bin/bash', '/usr/bin/bash']) || '/bin/sh');
  // detached: the command gets a process group of its own, so Stop can end every process in it.
  return { file: env.SHELL || fallback, args: ['-c', command], options: { detached: true } };
}

/** Runs a small system tool and resolves with what it printed, or '' when it fails. */
function output(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 3000, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
  });
}

/**
 * Ends a process and everything it started. Resolves with false when a gentle
 * stop was refused (Windows console programs can only be ended forcefully).
 */
function endTree(pid, force) {
  if (WINDOWS) {
    return new Promise((resolve) => {
      execFile(windowsTool('taskkill.exe'), ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])],
        { timeout: 5000, windowsHide: true }, (err) => resolve(!err));
    });
  }
  try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM'); } catch { /* already gone */ }
  return Promise.resolve(true);
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function tryConnect(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(400, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** True when something is already listening on the port (IPv4 or IPv6 loopback). */
async function portInUse(port) {
  const [v4, v6] = await Promise.all([tryConnect(port, '127.0.0.1'), tryConnect(port, '::1')]);
  return v4 || v6;
}

/** Best effort: "node (PID 123)" for whoever listens on the port, or ''. */
async function portOwner(port) {
  const describe = (name, pid) => (pid ? `${name || 'another process'} (PID ${pid})` : '');
  if (WINDOWS) {
    // "  TCP    127.0.0.1:3000    0.0.0.0:0    LISTENING    1234"
    const line = (await output(windowsTool('netstat.exe'), ['-ano'])).split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/))
      .find((cols) => cols[0] === 'TCP' && cols[3] === 'LISTENING' && cols[1].endsWith(`:${port}`));
    if (!line) return '';
    const pid = line[4];
    // "node.exe","1234","Console","1","45,000 K"
    const task = await output(windowsTool('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    return describe((task.match(/^"([^"]+)"/m) || [])[1], pid);
  }
  const lsof = firstExisting(['/usr/sbin/lsof', '/usr/bin/lsof']);
  if (lsof) {
    const out = await output(lsof, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']);
    const pid = (out.match(/^p(\d+)$/m) || [])[1];
    if (pid) return describe((out.match(/^c(.+)$/m) || [])[1], pid);
  }
  // Many Linux systems have no lsof, but all have ss: users:(("node",pid=1234,fd=21))
  const ss = firstExisting(['/usr/bin/ss', '/usr/sbin/ss', '/bin/ss', '/sbin/ss']);
  if (ss) {
    const out = await output(ss, ['-H', '-ltnp', `sport = :${port}`]);
    const m = out.match(/\("([^"]+)",pid=(\d+)/);
    if (m) return describe(m[1], m[2]);
  }
  return '';
}

function normalizeUrl(raw) {
  let url = raw.replace(/[.,;:!]+$/, '');
  url = url.replace(/^(https?:\/\/)(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\])/i, '$1localhost');
  return url;
}

class Runner extends EventEmitter {
  /** @param {{ getEnv: () => Record<string, string> }} options */
  constructor({ getEnv }) {
    super();
    this.getEnv = getEnv;
    /** @type {Map<string, Map<string, object>>} */
    this.projects = new Map();
  }

  _state(projectId, serviceId) {
    let services = this.projects.get(projectId);
    if (!services) { services = new Map(); this.projects.set(projectId, services); }
    let st = services.get(serviceId);
    if (!st) {
      st = {
        status: 'stopped', child: null, url: '', urlFromLog: false, exitCode: null,
        startedAt: null, log: [], logSize: 0, pending: '', flushTimer: null,
        tail: '', atLineStart: true, stopRequested: false, exited: null, generation: 0,
      };
      services.set(serviceId, st);
    }
    return st;
  }

  _busy(st) {
    return st.status === 'running' || st.status === 'setup' || st.status === 'stopping';
  }

  // ------------------------------------------------------------ output

  _append(projectId, serviceId, st, text, { scanUrl = false } = {}) {
    if (!text) return;
    st.log.push(text);
    st.logSize += text.length;
    while (st.logSize > LOG_LIMIT && st.log.length > 1) st.logSize -= st.log.shift().length;
    st.atLineStart = text.endsWith('\n');

    if (scanUrl && !st.urlFromLog) {
      const clean = (st.tail + text).replace(ANSI, '');
      const match = clean.match(LOCAL_URL);
      if (match) {
        st.url = normalizeUrl(match[0]);
        st.urlFromLog = true;
        this.emit('state', projectId);
      }
      st.tail = text.slice(-300);
    }

    st.pending += text;
    if (!st.flushTimer) {
      st.flushTimer = setTimeout(() => {
        st.flushTimer = null;
        const chunk = st.pending;
        st.pending = '';
        this.emit('log', projectId, serviceId, chunk);
      }, FLUSH_MS);
    }
  }

  /** A line written by the launcher itself, not by the project. */
  _note(projectId, serviceId, st, text, kind = 'info') {
    const prefix = st.atLineStart ? '' : '\n';
    this._append(projectId, serviceId, st, `${prefix}\x1b[1;${NOTE_COLORS[kind]}m▸ ${text}\x1b[0m\n`);
  }

  // ------------------------------------------------------------ processes

  /** Runs one shell command to completion. Resolves with { code, signal }. */
  _exec(projectId, serviceId, st, command, cwd, extraEnv, scanUrl) {
    return new Promise((resolve) => {
      const env = {
        ...this.getEnv(),
        FORCE_COLOR: '1',
        CLICOLOR_FORCE: '1',
        PYTHONUNBUFFERED: '1',
        ...extraEnv,
      };
      let child;
      try {
        const shell = shellCommand(command, env);
        child = spawn(shell.file, shell.args, { ...shell.options, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        this._note(projectId, serviceId, st, `Could not start: ${err.message}`, 'error');
        return resolve({ code: 127, signal: null });
      }
      st.child = child;
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (st.child === child) st.child = null;
        resolve(result);
      };
      for (const stream of [child.stdout, child.stderr]) {
        const decoder = new StringDecoder('utf8');
        stream.on('data', (buf) => this._append(projectId, serviceId, st, decoder.write(buf), { scanUrl }));
        stream.on('end', () => this._append(projectId, serviceId, st, decoder.end(), { scanUrl }));
      }
      child.on('error', (err) => {
        this._note(projectId, serviceId, st, `Could not start: ${err.message}`, 'error');
        finish({ code: 127, signal: null });
      });
      // 'exit' fires when the shell ends; a grandchild holding the pipe open must not keep us "running".
      child.on('exit', (code, signal) => setTimeout(() => finish({ code, signal }), 150));
      child.on('close', (code, signal) => finish({ code, signal }));
    });
  }

  _watchPort(projectId, st, port, generation) {
    const deadline = Date.now() + 180000;
    const tick = async () => {
      if (st.generation !== generation || st.status !== 'running' || st.url || Date.now() > deadline) return;
      if (await portInUse(port)) {
        if (st.generation === generation && st.status === 'running' && !st.url) {
          st.url = `http://localhost:${port}`;
          this.emit('state', projectId);
        }
        return;
      }
      setTimeout(tick, 500);
    };
    setTimeout(tick, 500);
  }

  async _launch(project, service, { forceSetup = false, setupOnly = false } = {}) {
    const pid = project.id;
    const sid = service.id;
    const st = this._state(pid, sid);
    if (this._busy(st)) return;

    const generation = ++st.generation;
    st.stopRequested = false;
    st.url = '';
    st.urlFromLog = false;
    st.exitCode = null;
    st.log = [];
    st.logSize = 0;
    st.tail = '';
    st.atLineStart = true;
    st.startedAt = Date.now();
    let release;
    st.exited = new Promise((r) => { release = r; });
    this.emit('reset', pid, sid);

    const end = (status, exitCode = null) => {
      st.status = status;
      st.exitCode = exitCode;
      st.url = '';
      st.urlFromLog = false;
      this.emit('state', pid);
      release();
    };

    const cwd = service.cwd ? path.resolve(project.path, service.cwd) : project.path;
    // A part's folder is a folder inside the project, never somewhere else on the disk.
    const inside = path.relative(project.path, cwd);
    if (inside.startsWith('..') || path.isAbsolute(inside)) {
      this._note(pid, sid, st, `The folder for this part (${service.cwd}) is outside the project, so it was not started. Edit the project to fix it.`, 'error');
      return end('crashed', 1);
    }
    if (!isDir(cwd)) {
      this._note(pid, sid, st, `Folder not found: ${cwd}`, 'error');
      return end('crashed', 1);
    }
    const env = service.env && typeof service.env === 'object' ? service.env : {};

    const setupNeeded = service.setup && service.setup.trim() && (
      forceSetup || (service.setupCheck && !fs.existsSync(path.resolve(cwd, service.setupCheck)))
    );
    if (setupNeeded) {
      st.status = 'setup';
      this.emit('state', pid);
      this._note(pid, sid, st, `Setting up: ${service.setup}`);
      const { code, signal } = await this._exec(pid, sid, st, service.setup, cwd, env, false);
      if (st.stopRequested) { this._note(pid, sid, st, 'Stopped'); return end('stopped'); }
      if (code !== 0) {
        this._note(pid, sid, st, `Setup failed (${signal || `exit code ${code}`})`, 'error');
        return end('crashed', code === null ? 1 : code);
      }
      this._note(pid, sid, st, 'Setup finished', 'ok');
    } else if (setupOnly) {
      this._note(pid, sid, st, 'Nothing to set up for this part');
    }
    if (setupOnly) return end('stopped');

    if (!service.command || !service.command.trim()) {
      this._note(pid, sid, st, 'No run command yet. Edit the project to add one.', 'warn');
      return end('stopped');
    }

    // Mark the part as running before the first pause below. Otherwise a Stop
    // pressed right after Run would find nothing to stop, and a second Run
    // would start the command twice.
    st.status = 'running';
    this.emit('state', pid);

    let portBusy = false;
    if (service.port) {
      portBusy = await portInUse(service.port);
      if (portBusy) {
        const owner = await portOwner(service.port);
        this._note(pid, sid, st,
          `Port ${service.port} is already used by ${owner || 'another process'}. This may pick another port or fail to start.`, 'warn');
      }
    }
    // Stop may have been pressed while the port was being checked.
    if (st.stopRequested) { this._note(pid, sid, st, 'Stopped'); return end('stopped'); }

    this._note(pid, sid, st, `Running: ${service.command}`);
    if (service.port && !portBusy) this._watchPort(pid, st, service.port, generation);

    const { code, signal } = await this._exec(pid, sid, st, service.command, cwd, env, true);
    if (st.stopRequested) {
      this._note(pid, sid, st, 'Stopped');
      return end('stopped');
    }
    if (code === 0) {
      this._note(pid, sid, st, 'Finished', 'ok');
      return end('stopped', 0);
    }
    this._note(pid, sid, st, `Stopped unexpectedly (${signal || `exit code ${code}`})`, 'error');
    return end('crashed', code === null ? 1 : code);
  }

  // ------------------------------------------------------------ public API

  /** Starts every part of the project that is not already running. */
  start(project) {
    for (const service of project.services) this._launch(project, service);
  }

  /** Runs the setup command of every part, whether or not it looks needed. */
  runSetup(project) {
    for (const service of project.services) this._launch(project, service, { forceSetup: true, setupOnly: true });
  }

  async _stopService(projectId, st, command = '') {
    if (!this._busy(st)) return;
    st.stopRequested = true;
    if (st.status !== 'stopping') {
      st.status = 'stopping';
      this.emit('state', projectId);
    }
    const child = st.child;
    let timer = null;
    let exited = false;
    if (child && child.pid) {
      const grace = /\bdocker\b/.test(command) ? DOCKER_GRACE_MS : STOP_GRACE_MS;
      timer = setTimeout(() => endTree(child.pid, true), grace);
      endTree(child.pid, false).then((gentle) => {
        // Refused: there is no point waiting out the grace period.
        if (!gentle && !exited) { clearTimeout(timer); endTree(child.pid, true); }
      });
    }
    await st.exited;
    exited = true;
    clearTimeout(timer);
  }

  /** Stops every part of a project. Resolves when all processes are gone. */
  async stop(projectId, project) {
    const services = this.projects.get(projectId);
    if (!services) return;
    const commandOf = (sid) => (project && project.services.find((s) => s.id === sid) || {}).command || '';
    await Promise.all([...services].map(([sid, st]) => this._stopService(projectId, st, commandOf(sid))));
  }

  async stopAll() {
    await Promise.all([...this.projects.keys()].map((id) => this.stop(id)));
  }

  /** Last resort on quit: no waiting, just end every process tree that is left. */
  killAllNow() {
    for (const services of this.projects.values()) {
      for (const st of services.values()) {
        if (!st.child || !st.child.pid) continue;
        if (WINDOWS) {
          try {
            execFileSync(windowsTool('taskkill.exe'), ['/PID', String(st.child.pid), '/T', '/F'], { timeout: 3000, windowsHide: true, stdio: 'ignore' });
          } catch { /* already gone */ }
        } else {
          try { process.kill(-st.child.pid, 'SIGTERM'); } catch { /* already gone */ }
        }
      }
    }
  }

  isBusy(projectId) {
    const services = this.projects.get(projectId);
    return !!services && [...services.values()].some((st) => this._busy(st));
  }

  busyProjectIds() {
    return [...this.projects.keys()].filter((id) => this.isBusy(id));
  }

  forget(projectId) {
    this.projects.delete(projectId);
  }

  /**
   * Everything a part has printed so far. Output still waiting to be sent is
   * sent first, so the caller can treat the returned text as complete up to
   * now and simply append the 'log' events that arrive afterwards.
   */
  getLog(projectId, serviceId) {
    const services = this.projects.get(projectId);
    const st = services && services.get(serviceId);
    if (!st) return '';
    if (st.flushTimer) {
      clearTimeout(st.flushTimer);
      st.flushTimer = null;
      const chunk = st.pending;
      st.pending = '';
      this.emit('log', projectId, serviceId, chunk);
    }
    return st.log.join('');
  }

  /** Current state of a project in a form that is safe to send to the window. */
  snapshot(project) {
    const services = this.projects.get(project.id) || new Map();
    const out = { status: 'stopped', url: '', startedAt: null, services: {} };
    const seen = new Set();
    const urls = [];
    for (const service of project.services) {
      const st = services.get(service.id);
      const status = st ? st.status : 'stopped';
      seen.add(status);
      out.services[service.id] = {
        status,
        url: st ? st.url : '',
        exitCode: st ? st.exitCode : null,
        startedAt: st ? st.startedAt : null,
      };
      if (st && st.url) urls.push({ name: service.name, url: st.url });
      if (st && this._busy(st) && (!out.startedAt || st.startedAt < out.startedAt)) out.startedAt = st.startedAt;
    }
    out.status = ['stopping', 'setup', 'running', 'crashed'].find((s) => seen.has(s)) || 'stopped';
    if (out.status === 'running' || out.status === 'setup') {
      const front = urls.find((u) => /front|client|web|ui/i.test(u.name));
      const detected = (front || urls[0] || {}).url || '';
      // A hand-written address is only useful once something is actually up.
      out.url = project.url && seen.has('running') ? project.url : detected;
    }
    return out;
  }
}

module.exports = { Runner, portInUse, normalizeUrl };
