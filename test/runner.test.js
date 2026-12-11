'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Runner } = require('../src/main/runner');

// The commands below are written so that the shell of every system reads them the same way:
// zsh or bash on macOS and Linux, cmd.exe on Windows. Anything more is done in small Node scripts.
const NODE = `"${process.execPath}"`;
const IDLE = `${NODE} -e "setInterval(() => {}, 1000)"`;

function tmpProject(services) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-run-'));
  return {
    id: `p-${Math.random().toString(36).slice(2)}`,
    name: 'fixture',
    path: dir,
    url: '',
    services: services.map((s, i) => ({ id: `s${i}`, name: `part${i}`, cwd: '', setup: '', setupCheck: '', port: null, env: {}, ...s })),
  };
}

function newRunner() {
  return new Runner({ getEnv: () => ({ ...process.env }) });
}

/** Writes a Node script into the project and returns the command that runs it. */
function script(project, name, code) {
  const file = path.join(project.path, name);
  fs.writeFileSync(file, code);
  return `${NODE} "${file}"`;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Waits until `check()` is truthy, re-testing on every runner event. */
function until(runner, check, label, ms = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error(`timed out waiting for: ${label}`)); }, ms);
    const poll = setInterval(tryNow, 50);
    function cleanup() {
      clearTimeout(timer);
      clearInterval(poll);
      runner.off('state', tryNow);
      runner.off('log', tryNow);
    }
    function tryNow() {
      let value;
      try { value = check(); } catch (err) { cleanup(); return reject(err); }
      if (value) { cleanup(); resolve(value); }
    }
    runner.on('state', tryNow);
    runner.on('log', tryNow);
    tryNow();
  });
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test('a command that finishes ends as stopped with its output kept', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo hello-from-project' }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.exitCode === 0, 'exit 0');
  const snap = runner.snapshot(project);
  assert.equal(snap.status, 'stopped');
  const log = runner.getLog(project.id, 's0');
  assert.match(log, /Running: echo hello-from-project/);
  assert.match(log, /hello-from-project\r?\n/);
  assert.match(log, /Finished/);
});

test('a failing command is reported as crashed with its exit code', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: '' }]);
  project.services[0].command = script(project, 'fail.js', 'console.error("boom"); process.exit(3);');
  runner.start(project);
  await until(runner, () => runner.snapshot(project).status === 'crashed', 'crashed');
  assert.equal(runner.snapshot(project).services.s0.exitCode, 3);
  assert.match(runner.getLog(project.id, 's0'), /boom/);
  assert.match(runner.getLog(project.id, 's0'), /Stopped unexpectedly \(exit code 3\)/);
});

test('the local address is picked up from the output, and Stop ends the whole process tree', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: '' }]);
  // The two children stand in for the helpers a dev server starts; their process ids are written down.
  project.services[0].command = script(project, 'server.js', `
    const { spawn } = require('child_process');
    const helpers = [1, 2].map(() => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }));
    require('fs').writeFileSync(${JSON.stringify(path.join(project.path, 'pids.json'))}, JSON.stringify(helpers.map((h) => h.pid)));
    console.log("  Local:   \x1b[36mhttp://127.0.0.1:4567/\x1b[0m");
    setInterval(() => {}, 1000);
  `);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).url && fs.existsSync(path.join(project.path, 'pids.json')), 'url');
  const snap = runner.snapshot(project);
  assert.equal(snap.status, 'running');
  assert.equal(snap.url, 'http://localhost:4567/');

  const pids = [runner.projects.get(project.id).get('s0').child.pid, ...JSON.parse(fs.readFileSync(path.join(project.path, 'pids.json'), 'utf8'))];
  assert.ok(pids.every(alive));
  await runner.stop(project.id, project);
  const after = runner.snapshot(project);
  assert.equal(after.status, 'stopped');
  assert.equal(after.url, '');
  // Windows may take a moment to clear a process away after it was ended.
  const deadline = Date.now() + 5000;
  while (pids.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(pids.filter(alive), [], 'every process in the tree should be gone');
  assert.match(runner.getLog(project.id, 's0'), /▸ Stopped/);
});

test('setup runs only when its marker is missing, then the run command starts', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo run-ran', setup: 'mkdir deps && echo setup-ran', setupCheck: 'deps' }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.exitCode === 0, 'first run');
  const first = runner.getLog(project.id, 's0');
  assert.ok(first.indexOf('setup-ran') !== -1 && first.indexOf('setup-ran') < first.indexOf('run-ran'), 'setup before run');
  assert.match(first, /Setup finished/);

  runner.start(project);
  await until(runner, () => /run-ran/.test(runner.getLog(project.id, 's0')) && runner.snapshot(project).services.s0.exitCode === 0, 'second run');
  assert.doesNotMatch(runner.getLog(project.id, 's0'), /setup-ran/, 'setup is skipped once deps exists');
});

test('a failed setup stops there and never runs the command', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo should-not-run', setup: 'echo installing && exit 2', setupCheck: 'deps' }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).status === 'crashed', 'crashed');
  const log = runner.getLog(project.id, 's0');
  assert.match(log, /Setup failed \(exit code 2\)/);
  assert.doesNotMatch(log, /should-not-run/);
});

test('Stop during setup cancels it', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo should-not-run', setup: IDLE, setupCheck: 'deps' }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).status === 'setup', 'setup');
  await runner.stop(project.id, project);
  assert.equal(runner.snapshot(project).status, 'stopped');
  assert.doesNotMatch(runner.getLog(project.id, 's0'), /should-not-run/);
});

test('a configured port gives an address even when the project prints none', async () => {
  const runner = newRunner();
  const port = await freePort();
  const project = tmpProject([{ command: '', port }]);
  project.services[0].command = script(project, 'serve.js', `require("http").createServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1")`);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).url, 'url from port');
  assert.equal(runner.snapshot(project).url, `http://localhost:${port}`);
  await runner.stop(project.id, project);
});

test('a busy port is called out before starting', async () => {
  const runner = newRunner();
  const server = net.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const project = tmpProject([{ command: 'echo started-anyway', port }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.exitCode === 0, 'exit');
  assert.match(runner.getLog(project.id, 's0'), new RegExp(`Port ${port} is already used by .*PID ${process.pid}`));
  server.close();
});

test('parts of a multi-part project run side by side and report separately', async () => {
  const runner = newRunner();
  const project = tmpProject([{ name: 'Frontend' }, { name: 'Backend' }, { name: 'Worker', command: 'exit 9' }]);
  project.services[0].command = script(project, 'front.js', 'console.log("ready on http://localhost:5199"); setInterval(() => {}, 1000);');
  project.services[1].command = script(project, 'back.js', 'console.log("api on http://localhost:8199"); setInterval(() => {}, 1000);');
  runner.start(project);
  await until(runner, () => {
    const s = runner.snapshot(project).services;
    return s.s0.url && s.s1.url && s.s2.status === 'crashed';
  }, 'all three parts settled');
  const snap = runner.snapshot(project);
  assert.equal(snap.status, 'running', 'still running while any part is up');
  assert.equal(snap.url, 'http://localhost:5199', 'the frontend address is the one to open');
  assert.equal(snap.services.s1.url, 'http://localhost:8199');
  await runner.stop(project.id, project);
  assert.equal(runner.snapshot(project).status, 'crashed', 'the crashed part is still flagged after stopping the rest');
  assert.equal(runner.isBusy(project.id), false);
});

test('extra environment variables and the part folder are applied', async () => {
  const runner = newRunner();
  const project = tmpProject([{ cwd: 'sub', env: { GREETING: 'hi' } }]);
  fs.mkdirSync(path.join(project.path, 'sub'));
  project.services[0].command = script(project, 'greet.js', 'console.log(`${process.env.GREETING} from ${require("path").basename(process.cwd())}`);');
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.exitCode === 0, 'exit');
  assert.match(runner.getLog(project.id, 's0'), /hi from sub/);
});

test('a missing folder is an error, not a silent failure', async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo hi', cwd: 'does-not-exist' }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).status === 'crashed', 'crashed');
  assert.match(runner.getLog(project.id, 's0'), /Folder not found/);
});

test('Stop pressed right after Run cancels the start', async () => {
  const runner = newRunner();
  const port = await freePort();
  const project = tmpProject([{ port }]);
  project.services[0].command = script(project, 'touch.js', 'require("fs").writeFileSync("started.txt", ""); setInterval(() => {}, 1000);');
  runner.start(project);
  assert.equal(runner.isBusy(project.id), true, 'busy from the moment Run is pressed');
  assert.equal(runner.snapshot(project).status, 'running');
  await runner.stop(project.id, project);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(runner.snapshot(project).status, 'stopped');
  assert.equal(runner.isBusy(project.id), false);
  assert.equal(fs.existsSync(path.join(project.path, 'started.txt')), false, 'the command never ran');
});

test('pressing Run twice starts the command once', async () => {
  const runner = newRunner();
  const port = await freePort();
  const project = tmpProject([{ port }]);
  project.services[0].command = script(project, 'count.js', 'require("fs").appendFileSync("runs.txt", "started\\n"); setInterval(() => {}, 1000);');
  runner.start(project);
  runner.start(project);
  await until(runner, () => fs.existsSync(path.join(project.path, 'runs.txt')), 'command started');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fs.readFileSync(path.join(project.path, 'runs.txt'), 'utf8'), 'started\n');
  await runner.stop(project.id, project);
  assert.equal(runner.isBusy(project.id), false);
});

test('a part whose folder is outside the project is refused, and nothing is started', async () => {
  const marker = path.join(os.tmpdir(), `rma-escape-${Date.now()}`);
  const project = tmpProject([{ command: `echo x > "${marker}"`, cwd: '../..' }]);
  const runner = newRunner();
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.status === 'crashed', 'refused');
  assert.match(runner.getLog(project.id, 's0'), /is outside the project, so it was not started/);
  assert.equal(fs.existsSync(marker), false);
});

test('Windows: a command line is read by cmd.exe, so && and %NAME% work as they do in a Command Prompt', { skip: process.platform !== 'win32' }, async () => {
  const runner = newRunner();
  const project = tmpProject([{ command: 'echo first && echo %GREETING%', env: { GREETING: 'from-cmd' } }]);
  runner.start(project);
  await until(runner, () => runner.snapshot(project).services.s0.exitCode === 0, 'exit 0');
  const log = runner.getLog(project.id, 's0');
  assert.match(log, /first/);
  assert.match(log, /from-cmd/);
});
