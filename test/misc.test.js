'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AnsiParser } = require('../src/renderer/ansi');
const { extractRecipe, toRecipe, explainFailure } = require('../src/main/ai');
const { Store } = require('../src/main/store');
const { buildMenu } = require('../src/main/tray');
const platform = require('../src/main/platform');

// The plain-words messages below are the ones a Mac shows ("on this Mac", "in Terminal").
platform.force('darwin');

const flatten = (tokens) => tokens.map((t) => (t.t === 'text' ? `${t.cls ? `<${t.cls}>` : ''}${t.text}` : `[${t.t}]`)).join('');

test('ANSI: colours become classes, other escape codes disappear', () => {
  const p = new AnsiParser();
  assert.equal(flatten(p.feed('plain \x1b[1;32mok\x1b[0m done\n')), 'plain <a-bold a-fg2>ok done[nl]');
  assert.equal(flatten(p.feed('\x1b[2K\x1b[1Gprogress\x1b]0;title\x07!')), 'progress!');
  assert.equal(flatten(p.feed('\x1b[91mbright\x1b[39m back')), '<a-fg9>bright back');
});

test('ANSI: 256-colour and true-colour codes carry an explicit colour', () => {
  const p = new AnsiParser();
  const [a] = p.feed('\x1b[38;5;208morange');
  assert.equal(a.color, 'rgb(255,135,0)');
  const [b] = p.feed('\x1b[38;2;10;20;30mrgb');
  assert.equal(b.color, 'rgb(10,20,30)');
  const [c] = p.feed('\x1b[0mreset');
  assert.equal(c.color, null);
});

test('ANSI: an escape code split across two chunks is still understood', () => {
  const p = new AnsiParser();
  assert.equal(flatten(p.feed('a\x1b[3')), 'a');
  assert.equal(flatten(p.feed('1mred')), '<a-fg1>red');
  assert.equal(flatten(p.feed('\x1b[0mline\r')), 'line');
  assert.equal(flatten(p.feed('\nnext')), '[nl]next', 'CR at the end of one chunk + LF at the start of the next is one line break');
  assert.equal(flatten(p.feed('10%\r20%')), '10%[cr]20%');
});

test('Claude answer: structured output is preferred, JSON inside text also works, errors are passed on', () => {
  const answer = { framework: 'Flask', parts: [{ name: 'App', folder: '', command: 'python app.py', setup: '', setupCheck: '', port: 5000 }], url: '', notes: '' };
  assert.deepEqual(extractRecipe(JSON.stringify({ is_error: false, result: 'done', structured_output: answer })), answer);
  assert.deepEqual(extractRecipe(JSON.stringify({ is_error: false, result: `Here you go:\n${JSON.stringify(answer)}` })), answer);
  assert.deepEqual(extractRecipe(JSON.stringify({ is_error: true, result: 'API Error: 503' })), { error: 'API Error: 503' });
  assert.equal(extractRecipe('not json'), null);
});

test('Claude answer: turned into a recipe with safe values', () => {
  const recipe = toRecipe('/tmp/My Project', {
    framework: 'FastAPI + Vite',
    parts: [
      { name: 'API', folder: './backend/', command: '.venv/bin/python -m uvicorn main:app', setup: 'python3 -m venv .venv', setupCheck: '.venv', port: 8000 },
      { name: 'Web', folder: 'frontend', command: 'npm run dev', setup: 'npm install', setupCheck: 'node_modules', port: 0 },
    ],
    url: 'javascript:alert(1)',
    notes: 'Needs OPENAI_API_KEY in backend/.env.',
  });
  assert.equal(recipe.name, 'My Project');
  assert.equal(recipe.type, 'multi');
  assert.equal(recipe.url, '', 'only http(s) addresses are accepted');
  assert.equal(recipe.aiNotes, 'Needs OPENAI_API_KEY in backend/.env.');
  assert.deepEqual(recipe.services.map((s) => [s.name, s.cwd, s.port]), [['API', 'backend', 8000], ['Web', 'frontend', null]]);
  assert.equal(toRecipe('/tmp/x', { parts: [] }), null);
});

test('Ask Claude: a failure is explained in plain words', () => {
  const gateway = explainFailure('API Error: 503 no channel available for this model (request id: 2026xyz). This is a server-side issue, usually temporary — try again in a moment. If it persists, check your inference gateway (gateway.example.org).');
  assert.match(gateway, /^Claude could not be reached\. Claude Code on this Mac is set up to use gateway\.example\.org, and that service turned the request down \(error 503\)\./);
  assert.match(gateway, /Detect again, ask another AI, or type the command yourself\.$/);
  assert.equal(/request id|no channel/.test(gateway), false, 'no raw server text');

  assert.match(explainFailure('Not logged in · Please run /login'), /^Claude Code is not signed in on this Mac\./);
  assert.match(explainFailure('Failed to authenticate: OAuth session expired and could not be refreshed'), /not signed in/);
  assert.match(explainFailure('API Error: 529 Overloaded'), /^Claude could not be reached\. The service Claude Code uses turned the request down \(error 529\)/);
  assert.match(explainFailure('Something odd happened'), /^Claude Code could not answer: Something odd happened Check that the "claude" command works in Terminal\./);
});

test('Store: projects survive a restart, unknown fields are dropped, removing keeps the files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-store-'));
  const projectDir = path.join(dir, 'proj');
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, 'keep.txt'), 'x');
  const file = path.join(dir, 'data', 'projects.json');

  const store = new Store(file);
  const saved = store.upsert({
    name: 'Proj', path: projectDir, runtime: { status: 'running' },
    services: [{ name: 'App', command: ' npm run dev ', port: '3000', env: { GOOD: 1, 'bad name': 2 }, needsSetup: true }],
  });
  store.setNotes(saved.id, 'remember the VPN');
  assert.equal(store.hasPath(projectDir + '/'), true);

  const again = new Store(file).get(saved.id);
  assert.equal(again.notes, 'remember the VPN');
  assert.equal(again.runtime, undefined);
  assert.deepEqual(again.services[0], { id: again.services[0].id, name: 'App', command: 'npm run dev', cwd: '', setup: '', setupCheck: '', port: 3000, env: { GOOD: '1' } });

  const store2 = new Store(file);
  store2.remove(saved.id);
  assert.equal(new Store(file).list().length, 0);
  assert.equal(fs.existsSync(path.join(projectDir, 'keep.txt')), true);
});

test('Store: a pin is remembered, survives an edit, and can be taken off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-store-'));
  const file = path.join(dir, 'projects.json');
  const store = new Store(file);
  const a = store.upsert({ name: 'A', path: dir, services: [{ command: 'npm start' }] });
  assert.equal(a.pinned, false, 'nothing is pinned until asked');

  store.setPinned(a.id, true);
  assert.equal(new Store(file).get(a.id).pinned, true, 'still pinned after a restart');

  // The editor saves the whole project again; a save that does not mention the pin keeps it.
  const { pinned, ...edited } = store.get(a.id);
  store.upsert({ ...edited, name: 'A renamed' });
  assert.equal(new Store(file).get(a.id).pinned, true);
  assert.equal(new Store(file).get(a.id).name, 'A renamed');

  store.setPinned(a.id, false);
  assert.equal(new Store(file).get(a.id).pinned, false);
  store.setPinned('no-such-id', true); // ignored, no crash
});

test('Store: a damaged file is set aside instead of being overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-store-'));
  const file = path.join(dir, 'projects.json');
  fs.writeFileSync(file, '{ this is not json');
  const store = new Store(file);
  assert.equal(store.list().length, 0);
  assert.equal(fs.readdirSync(dir).some((n) => n.startsWith('projects.json.broken-')), true);
});

test('Menu bar: running projects get Open/Stop, idle ones start with one click', () => {
  const calls = [];
  const actions = {
    start: (id) => calls.push(['start', id]), stop: (id) => calls.push(['stop', id]), restart: () => {},
    openUrl: (url) => calls.push(['open', url]), show: (id) => calls.push(['show', id]),
    stopAll: () => calls.push(['stopAll']), quit: () => {}, setOpenAtLogin: () => {},
  };
  const projects = [
    { id: 'a', name: 'Alpha', services: [{ command: 'npm run dev' }], runtime: { status: 'running', url: 'http://localhost:3000', openUrl: 'http://alpha.localhost/', otherUrl: 'http://localhost:3000' } },
    { id: 'b', name: 'Beta', services: [{ command: 'npm start' }], runtime: { status: 'stopped', url: '' } },
    { id: 'c', name: 'Gamma', services: [{ command: '' }], runtime: { status: 'crashed', url: '' } },
  ];
  const { title, template } = buildMenu(projects, actions, { supported: true, enabled: false });
  const labels = template.map((i) => i.label || '-');
  assert.equal(title, ' 1');
  assert.deepEqual(labels, ['1 project running', '●  Alpha', '-', 'Run a project', 'Beta', '⚠︎ Gamma', '-', 'Stop All', 'Open Run My Apps', 'Open at Login', '-', 'Quit']);
  assert.deepEqual(template[1].submenu.map((i) => i.label || '-'), ['Open alpha.localhost', 'Open localhost:3000', 'Show Output', '-', 'Restart', 'Stop']);

  template[1].submenu[0].click();
  template[1].submenu[1].click();
  template[4].click();
  template[5].click(); // no run command: opens the window instead of starting nothing
  assert.deepEqual(calls, [['open', 'http://alpha.localhost/'], ['open', 'http://localhost:3000'], ['start', 'b'], ['show', 'c']]);

  const idle = buildMenu(projects.slice(1), actions, { supported: false, enabled: false });
  assert.equal(idle.title, '');
  assert.equal(idle.template[0].label, 'Nothing running');
  assert.equal(idle.template.some((i) => i.label === 'Stop All' || i.label === 'Open at Login'), false);
});

test('Menu bar: pinned projects are listed first, the rest keep their order', () => {
  const actions = { start: () => {}, stop: () => {}, restart: () => {}, openUrl: () => {}, show: () => {}, stopAll: () => {}, quit: () => {}, setOpenAtLogin: () => {} };
  const project = (name, status, pinned) => ({ id: name, name, pinned, services: [{ command: 'x' }], runtime: { status, url: '' } });
  const projects = [
    project('Alpha', 'stopped', false), project('Beta', 'running', false), project('Delta', 'stopped', true),
    project('Echo', 'running', true), project('Foxtrot', 'stopped', false), project('Golf', 'stopped', true),
  ];
  const labels = buildMenu(projects, actions, { supported: false, enabled: false }).template.map((i) => i.label || '-');
  assert.deepEqual(labels.slice(0, 9), ['2 projects running', '●  Echo', '●  Beta', '-', 'Run a project', 'Delta', 'Golf', 'Alpha', 'Foxtrot']);
});

test('Store: the saved list is private to the user, and only web addresses are kept as the address to open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-store-'));
  const file = path.join(dir, 'projects.json');
  const store = new Store(file);
  const web = store.upsert({ name: 'web', path: dir, url: 'http://localhost:3000', services: [{ command: 'x', env: { API_KEY: 'secret' } }] });
  const odd = store.upsert({ name: 'odd', path: dir, url: 'file:///etc/passwd', services: [{ command: 'x' }] });
  // Windows keeps no such permission bits: there the file is private by living in the user's own profile folder.
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(web.url, 'http://localhost:3000');
  assert.equal(odd.url, '');
});

test('Store: oversized or malformed input is cut down to something sensible', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-store-'));
  const store = new Store(path.join(dir, 'projects.json'));
  const saved = store.upsert({
    id: '../../weird id', name: 'n'.repeat(5000), path: dir, notes: 'x'.repeat(300000),
    services: Array.from({ length: 40 }, () => ({ id: { not: 'a string' }, command: 'c'.repeat(9000) })),
  });
  assert.match(saved.id, /^[a-f0-9]{10}$/, 'an id that is not a plain token is replaced');
  assert.equal(saved.name.length, 120);
  assert.equal(saved.notes.length, 100000);
  assert.equal(saved.services.length, 12);
  assert.equal(saved.services[0].command.length, 4000);
  assert.match(saved.services[0].id, /^[a-f0-9]{10}$/);
});
