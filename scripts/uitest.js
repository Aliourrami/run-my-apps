'use strict';
// Drives the real app end to end against throwaway fixture projects and saves
// screenshots. Uses its own data folder, so your real project list is untouched.
//
//   npx electron scripts/uitest.js [folder-for-screenshots]

const { app, clipboard, nativeTheme, screen } = require('electron');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const platform = require('../src/main/platform');
const terminal = require('../src/main/terminal');

const WINDOWS = process.platform === 'win32';
const WORDS = platform.words();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-ui-'));
const projectsDir = path.join(tmp, 'Projects');
const shotsDir = path.resolve(process.argv[2] || path.join(tmp, 'screenshots'));
fs.mkdirSync(projectsDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

app.setPath('userData', path.join(tmp, 'userData'));
app.setPath('documents', projectsDir); // the welcome screen's "Scan ~/Documents" button scans the fixtures

// ---------------------------------------------------------------- fixtures

const PORTS = { storefront: 47311, inventory: 47321, chatFront: 47331, chatBack: 47332 };

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function nodeServer(port, title) {
  return `const http = require('http');
const c = (n, s) => '\\x1b[' + n + 'm' + s + '\\x1b[0m';
console.log();
console.log('  ' + c('1;32', 'VITE v6.3.1') + '  ' + c(2, 'ready in') + ' ' + c(1, '312 ms'));
console.log();
http.createServer((req, res) => {
  // Answers to its own address only, as careful projects do.
  if (req.headers.host !== 'localhost:${port}') { res.statusCode = 403; return res.end('wrong address'); }
  console.log(c(2, new Date().toLocaleTimeString()) + ' ' + c(36, 'GET') + ' ' + req.url + ' ' + c(32, '200'));
  if (req.url === '/admin') { res.setHeader('Content-Type', 'text/html'); return res.end('<script>if (location.hostname !== "localhost") document.title = "Not found"</script>'); }
  res.end('<h1>${title}</h1>');
}).listen(${port}, () => {
  console.log('  ' + c(32, '➜') + '  ' + c(1, 'Local:') + '   ' + c(36, 'http://localhost:${port}/'));
  console.log('  ' + c(32, '➜') + '  ' + c(2, 'Network: use --host to expose'));
});
`;
}

function pythonServer(port) {
  return `import http.server
import socketserver

PORT = ${port}

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")

if __name__ == "__main__":
    socketserver.TCPServer.allow_reuse_address = True
    print(" * Serving app 'inventory'")
    print(" * Debug mode: on")
    print("\\x1b[31m\\x1b[1mWARNING: This is a development server. Do not use it in production.\\x1b[0m")
    print(f" * Running on http://127.0.0.1:{PORT}")
    print("\\x1b[33mPress CTRL+C to quit\\x1b[0m")
    with socketserver.TCPServer(("127.0.0.1", PORT), Handler) as httpd:
        httpd.serve_forever()
`;
}

function makeFixtures() {
  const p = (...parts) => path.join(projectsDir, ...parts);

  write(p('storefront', 'package.json'), JSON.stringify({ name: 'storefront', scripts: { dev: 'node server.js' } }, null, 2));
  write(p('storefront', 'server.js'), nodeServer(PORTS.storefront, 'storefront'));

  write(p('inventory-api', 'requirements.txt'), '# no third-party packages\n');
  write(p('inventory-api', 'app.py'), pythonServer(PORTS.inventory));

  write(p('chat-app', 'frontend', 'package.json'), JSON.stringify({ name: 'chat-frontend', scripts: { dev: 'node server.js' } }, null, 2));
  write(p('chat-app', 'frontend', 'server.js'), nodeServer(PORTS.chatFront, 'chat'));
  write(p('chat-app', 'backend', 'requirements.txt'), '# no third-party packages\n');
  write(p('chat-app', 'backend', 'main.py'), pythonServer(PORTS.chatBack));

  write(p('broken-thing', 'package.json'), JSON.stringify({ name: 'broken-thing', scripts: { dev: 'node crash.js' } }, null, 2));
  write(p('broken-thing', 'crash.js'), `console.log('Loading config...');
console.error('\\x1b[31mError: Missing required environment variable DATABASE_URL\\x1b[0m');
console.error('    at loadConfig (config.js:14:11)');
process.exit(1);
`);

  write(p('old-experiment', 'requirements.txt'), 'requests\n');
  write(p('old-experiment', 'helpers', 'util.py'), 'def helper():\n    return 1\n');

  write(p('Clients', 'landing-page', 'index.html'), '<h1>hi</h1>');
  write(p('Clients', 'landing-page', 'package.json'), JSON.stringify({ name: 'landing', scripts: { test: 'echo ok' } }, null, 2));
}

// Stand-ins for the AI command-line tools, so the test never talks to a real AI service.
// Asked "how does this run?" they answer the way the real tool does; started on a problem
// (the hand-over to a terminal) they write down what they were told and where.
// Each is a small Node script, installed the way it would be on this system: behind a shell
// script on macOS and Linux, and behind the .cmd file npm writes on Windows.
const fakeBin = path.join(tmp, 'bin');
const handedOver = []; // scripts the app wanted to open in a terminal
// A clipboard of the test's own, so whatever you have copied is left alone.
const board = { text: '', readText: async () => board.text, writeText: async (text) => { board.text = String(text); } };

function makeAssistants() {
  const answer = (who) => ({
    framework: 'Python',
    parts: [{ name: 'App', folder: '', command: `python3 from_${who}.py`, setup: '', setupCheck: '', port: 0 }],
    url: '',
    notes: `Made up by the stand-in ${who}.`,
  });
  const record = (who) => `fs.writeFileSync(path.join(__dirname, '${who}-help.txt'), args[0]);
  fs.writeFileSync(path.join(__dirname, '${who}-cwd.txt'), process.cwd());`;
  const put = (name, code) => {
    const script = path.join(fakeBin, `${name}.js`);
    write(script, `const fs = require('fs');\nconst path = require('path');\nconst args = process.argv.slice(2);\n${code}\n`);
    if (WINDOWS) {
      write(path.join(fakeBin, `${name}.cmd`), `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"node"  "%dp0%\\${name}.js" %*\r\n`);
    } else {
      // Electron itself acts as Node here, so the stand-ins need nothing else installed.
      write(path.join(fakeBin, name), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "$@"\n`);
      fs.chmodSync(path.join(fakeBin, name), 0o755);
    }
  };
  put('claude', `if (args[0] !== '-p') { ${record('claude')} process.exit(0); }
process.stdout.write(${JSON.stringify(JSON.stringify({ is_error: false, result: 'ok', structured_output: answer('claude') }))});`);
  put('codex', `if (args[0] !== 'exec') { ${record('codex')} process.exit(0); }
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], ${JSON.stringify(JSON.stringify(answer('codex')))});`);
}

// ---------------------------------------------------------------- driver helpers

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const problems = [];
let main;
let win;
let quitWithRunning = false;

function check(condition, label) {
  if (condition) console.log(`  ok   ${label}`);
  else { console.log(`  FAIL ${label}`); problems.push(label); }
}

const js = (code) => win.webContents.executeJavaScript(code, true);

async function waitFor(code, label, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const value = await js(code);
      if (value) return value;
    } catch { /* page busy: retry */ }
    await sleep(100);
  }
  problems.push(`timed out: ${label}`);
  console.log(`  FAIL timed out: ${label}`);
  return null;
}

const PAGE_HELPERS = `
  window.__t = {
    text: (el) => (el.textContent || '').trim(),
    find: (selector, text) => [...document.querySelectorAll(selector)].find((el) => window.__t.text(el).startsWith(text)),
    click: (selector, text) => {
      const el = text === undefined ? document.querySelector(selector) : window.__t.find(selector, text);
      if (!el) return false;
      el.click();
      return true;
    },
    selectProject: (name) => {
      const row = [...document.querySelectorAll('.row')].find((r) => window.__t.text(r.querySelector('.row-name')) === name);
      if (!row) return false;
      row.querySelector('.row-main').click();
      return true;
    },
    title: () => window.__t.text(document.querySelector('.title') || document.body),
  };
  true;
`;

async function shot(name) {
  await sleep(300);
  // Two animation frames, so the capture shows what the page has just drawn.
  await js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const image = await win.webContents.capturePage();
  const { width } = win.getContentBounds();
  fs.writeFileSync(path.join(shotsDir, `${name}.png`), image.resize({ width, quality: 'best' }).toPNG());
  console.log(`  shot ${name}.png`);
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setTimeout(500, () => { socket.destroy(); resolve(false); });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

/** What the browser would get for a local name: the page's text, or the error. */
function openName(host, where = '/') {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: main.getRouter().port || 1, path: where, headers: { Host: host }, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(`${res.statusCode} ${body}`));
    });
    req.on('error', (err) => resolve(err.code));
  });
}

async function select(name) {
  check(await js(`window.__t.selectProject(${JSON.stringify(name)})`), `select ${name}`);
  await waitFor(`window.__t.title() === ${JSON.stringify(name)}`, `${name} shown`);
}

// ---------------------------------------------------------------- the run

async function run() {
  makeFixtures();
  makeAssistants();
  main = require('../src/main/main.js');
  main.options.confirmQuit = false;
  main.options.assistantDirs = [fakeBin];
  main.options.openInTerminal = (script) => handedOver.push(script);
  main.options.clipboard = board;
  main.options.home = tmp; // folders are shown as ~/Projects/..., as they would be for a real user

  await app.whenReady();
  while (!main.getWindow()) await sleep(50);
  win = main.getWindow();
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') { console.log(`  page error: ${event.message}`); problems.push(`page error: ${event.message}`); }
  });
  win.webContents.on('render-process-gone', (_e, details) => problems.push(`window crashed: ${details.reason}`));
  win.setContentSize(1180, 760);
  await waitFor('document.readyState === "complete"', 'page loaded');
  await js(PAGE_HELPERS);

  check(main.getTray() && !main.getTray().isEmpty(), 'menu bar (tray) icon is created with a real image');

  console.log('Empty state');
  await waitFor('!!document.querySelector(".welcome")', 'welcome screen');
  await shot('01-welcome');

  console.log('Scan');
  check(await js('window.__t.click(".welcome .button.is-primary")'), 'click Scan');
  await waitFor('!!document.querySelector("#scanner[open] .scan-list")', 'scan results');
  const scanned = await js('[...document.querySelectorAll("#scanner .scan-item")].map((li) => ({ name: window.__t.text(li.querySelector(".scan-name")), command: window.__t.text(li.querySelector(".scan-command")), checked: li.querySelector("input").checked }))');
  console.log(scanned.map((s) => `       ${s.checked ? '[x]' : '[ ]'} ${s.name}: ${s.command}`).join('\n'));
  check(scanned.length === 6, `finds 6 projects (got ${scanned.length})`);
  check(scanned.find((s) => s.name === 'old-experiment' && !s.checked), 'the project with no run command is left unticked');
  await shot('02-scan-results');
  check(await js('window.__t.find("#scanner .scan-name", "old-experiment").click() || true'), 'tick the unsure project too');
  await waitFor('window.__t.text(document.querySelector("#scan-add")) === "Add 6 projects"', 'button counts 6');
  check(await js('window.__t.click("#scan-add")'), 'click Add');
  await waitFor('document.querySelectorAll(".row").length === 6', 'six projects listed');

  console.log('A stopped project');
  await select('storefront');
  await shot('03-stopped');

  console.log('Run a Node project');
  check(await js('window.__t.click(".button.is-run")'), 'click Run');
  await waitFor('!!window.__t.find(".head-actions .button", "Open storefront.localhost")', 'Open button shows the address');
  check(await portOpen(PORTS.storefront), 'the server really answers on its port');
  console.log(`       local names are served on port ${main.getRouter().port}`);
  check(await openName('storefront.localhost') === '200 <h1>storefront</h1>', 'its local name shows the same page');
  check((await openName('storefront.localhost', '/admin')).includes('location.hostname?.replace?.('), 'a page that accepts only localhost learns to accept the name');
  check((await openName('inventory-api.localhost')).includes('inventory-api is not running'), 'the name of a stopped project says it is not running');
  check((await openName('example.com')).startsWith('404'), 'any other name is refused');
  await waitFor('document.querySelector(".log").textContent.includes("VITE")', 'output is shown');
  await shot('04-running');

  // By now macOS has placed the icon; with one project running it also shows the count "1".
  // Linux does not say where a tray icon is, and Windows puts no count next to it.
  if (process.platform !== 'linux') {
    const idleWidth = 32;
    const trayBounds = main.getTray().bounds();
    // With more than one display, the menu bar can sit left of the main one, at a negative position.
    const onADisplay = screen.getAllDisplays().some((d) => trayBounds.x >= d.bounds.x && trayBounds.x < d.bounds.x + d.bounds.width);
    check(trayBounds.height > 0 && onADisplay, `menu bar icon is on screen (x=${trayBounds.x})`);
    if (process.platform === 'darwin') check(trayBounds.width > idleWidth, `menu bar icon shows the running count next to it (width ${trayBounds.width})`);
  }

  console.log('Run a Python project that needs setup first');
  await select('inventory-api');
  await shot('05-python-before');
  check(await js('window.__t.click(".button.is-run")'), 'click Run');
  await waitFor('document.querySelector(".lamp.is-large").dataset.status === "setup"', 'setting up');
  await shot('06-setting-up');
  await waitFor('!!window.__t.find(".head-actions .button", "Open inventory-api.localhost")', 'python server up after setup', 120000);
  check(fs.existsSync(path.join(projectsDir, 'inventory-api', '.venv', ...platform.venvPythonParts())), 'setup created the virtual environment');
  check(await portOpen(PORTS.inventory), 'python server answers');
  await shot('07-python-running');

  console.log('A multi-part project');
  await select('chat-app');
  check(!(await openName('inventory-api.localhost')).includes('not running'), 'a page waiting on the name now finds the project');
  await shot('08-multi-before');
  check(await js('window.__t.click(".button.is-run")'), 'click Run');
  await waitFor('document.querySelectorAll(".part-tab .lamp[data-status=running]").length === 2', 'both parts running', 120000);
  await waitFor('!!window.__t.find(".head-actions .button", "Open localhost:' + PORTS.chatFront + '")', 'opens the frontend address');
  check(await portOpen(PORTS.chatFront) && await portOpen(PORTS.chatBack), 'both servers answer');
  await shot('09-multi-frontend');
  check(await js('window.__t.click(".part-tab", "Backend")'), 'switch to Backend');
  await waitFor('document.querySelector(".log").textContent.includes("Running on http://127.0.0.1:' + PORTS.chatBack + '")', 'backend output shown');
  await shot('10-multi-backend');
  // The picture the README opens with: several projects running, one of them in view.
  await select('storefront');
  await waitFor('document.querySelector(".log").textContent.includes("ready in")', 'storefront output shown again');
  await shot('10b-readme');

  console.log('A project that fails');
  await select('broken-thing');
  check(await js('window.__t.click(".button.is-run")'), 'click Run');
  await waitFor('document.querySelector(".lamp.is-large").dataset.status === "crashed"', 'marked as stopped unexpectedly');
  await waitFor('document.querySelector(".log").textContent.includes("DATABASE_URL")', 'error output shown');
  await shot('11-crashed');

  console.log('Help from an AI when a project fails');
  const menuLabelsNow = '[...document.querySelectorAll("#menu .menu-item")].map((el) => window.__t.text(el))';
  await waitFor('!!document.querySelector(".callout [data-help]")', 'a Get help button appears next to the error');
  check(await js('window.__t.click(".callout [data-help]")'), 'click Get help');
  await waitFor('!document.querySelector("#menu").hidden', 'help menu open');
  const helpLabels = await js(menuLabelsNow);
  check(helpLabels.join('|') === `Ask Claude for help in ${WORDS.terminal}|Ask Codex for help in ${WORDS.terminal}|Copy a help request for any AI`,
    `the help menu lists each assistant and the copy option (${helpLabels.join(' | ')})`);
  await shot('11b-help-menu');
  check(await js(`window.__t.click(".menu-item", "Ask Codex for help in ${WORDS.terminal}")`), 'choose Codex in a terminal');
  const handDeadline = Date.now() + 5000;
  while (!handedOver.length && Date.now() < handDeadline) await sleep(50);
  const scriptName = `Ask Codex.${{ darwin: 'command', win32: 'ps1' }[process.platform] || 'sh'}`;
  check(handedOver.length === 1 && path.basename(handedOver[0] || '') === scriptName, 'the app prepared one hand-over script for the terminal');
  if (handedOver.length) {
    // Run the script the way the terminal would, against the stand-in, and read what it was told.
    if (WINDOWS) {
      const { file, args } = terminal.powershellLaunch(fs.readFileSync(handedOver[0], 'utf8'));
      spawnSync(file, args, { stdio: 'ignore' });
      // The assistant opens in a window of its own, so it may take a moment.
      const deadline = Date.now() + 30000;
      while (!fs.existsSync(path.join(fakeBin, 'codex-cwd.txt')) && Date.now() < deadline) await sleep(200);
      await sleep(300);
    } else {
      execFileSync(process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh', [handedOver[0]], { stdio: 'ignore' });
    }
    const told = fs.readFileSync(path.join(fakeBin, 'codex-help.txt'), 'utf8');
    const where = fs.readFileSync(path.join(fakeBin, 'codex-cwd.txt'), 'utf8').trim();
    check(told.includes('node crash.js') || told.includes('npm run dev'), 'the assistant is told how the project is started');
    check(told.includes('Missing required environment variable DATABASE_URL'), 'the assistant is given the error output');
    check(told.includes('exit code 1'), 'and the exit code');
    check(fs.realpathSync.native(where) === fs.realpathSync.native(path.join(projectsDir, 'broken-thing')), 'the assistant starts inside the project folder');
  }
  check(await js('window.__t.click(".callout [data-help]")'), 'open Get help again');
  check(await js('window.__t.click(".menu-item", "Copy a help request for any AI")'), 'choose Copy a help request');
  await waitFor('!document.querySelector("#toast").hidden && window.__t.text(document.querySelector("#toast")).startsWith("Copied")', 'a message says what was copied');
  const request = board.text;
  // Reading the real clipboard changes nothing; this only proves the call the app relies on works.
  check(typeof (await clipboard.readText()) === 'string', 'the real clipboard can be read');
  check(request.includes('DATABASE_URL') && request.includes('You cannot see my files') && request.includes('----- package.json -----'),
    'the copied request holds the error, and the project files an AI without access needs');

  console.log('A project with no run command');
  await select('old-experiment');
  check(await js('document.querySelector(".button.is-run").disabled'), 'Run is disabled');
  await shot('12-needs-command');

  console.log('Ask an AI how a project runs');
  const runCommand = 'document.querySelector("#editor .part-card input.mono").value';
  const aiResult = 'window.__t.text(document.querySelector("#ai-result") || document.createElement("i"))';
  // Codex was used a moment ago for the help request, so it is the one offered first now.
  check(await js('window.__t.click(".callout .button", "Ask Codex")'), 'the callout offers the assistant that was used last');
  await waitFor(`${runCommand} === "python3 from_codex.py"`, 'Codex’s suggestion is filled in');
  check((await js(aiResult)).startsWith('Codex filled this in. Read the commands before you save'), 'it says who filled it in, and to read it first');
  check(main.getStore().list().find((p) => p.name === 'old-experiment').services[0].command === '', 'nothing is saved until Save is pressed');

  check(await js('window.__t.click("#ask-ai")'), 'open Ask AI');
  await waitFor('!document.querySelector("#menu").hidden', 'Ask AI menu open');
  const askLabels = await js(menuLabelsNow);
  check(askLabels.join('|') === 'Ask Claude to read the project|Ask Codex to read the project|Copy the question for any AI|Paste the AI’s answer',
    `the menu lists the assistants, then copy and paste (${askLabels.join(' | ')})`);
  check(await js(`(() => {
    const menu = document.querySelector("#menu");
    const box = menu.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + 20, box.top + 14);
    return !!menu.closest("dialog") && menu.contains(top) && box.bottom <= window.innerHeight && box.right <= window.innerWidth;
  })()`), 'the menu is on top of the sheet and inside the window');
  await shot('12b-ask-ai-menu');

  // Escape closes the menu only; the sheet stays open.
  win.focus();
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await waitFor('document.querySelector("#menu").hidden', 'Escape closes the menu');
  await sleep(200);
  check(await js('!!document.querySelector("#editor[open]") && document.querySelector("#menu").parentNode === document.body'), 'the sheet is still open after Escape');

  check(await js('window.__t.click("#ask-ai") && window.__t.click(".menu-item", "Ask Claude to read the project")'), 'ask Claude instead');
  await waitFor(`${runCommand} === "python3 from_claude.py"`, 'Claude’s suggestion replaces it');
  check((await js(aiResult)).startsWith('Claude filled this in.') && (await js(aiResult)).includes('Made up by the stand-in claude.'), 'with Claude’s remark');

  check(await js('window.__t.click("#ask-ai") && window.__t.click(".menu-item", "Copy the question for any AI")'), 'copy the question');
  await waitFor('!!document.querySelector("#ai-notice")', 'the sheet says what was copied and what to do next');
  const question = board.text;
  check(question.includes('Reply with ONLY a JSON object') && question.includes('----- requirements.txt -----') && question.includes('helpers/'),
    'the copied question carries the project’s files and asks for an answer the app can read');
  await shot('12c-question-copied');

  board.text = ('Here you go!\n```json\n' + JSON.stringify({
    framework: 'Python', url: '', notes: '',
    parts: [{ name: 'App', folder: '', command: 'python3 pasted.py', setup: '', setupCheck: '', port: 0 }],
  }) + '\n```');
  check(await js('window.__t.click("#ask-ai") && window.__t.click(".menu-item", "Paste the AI")'), 'paste the answer');
  await waitFor(`${runCommand} === "python3 pasted.py"`, 'the pasted answer is filled in');
  check((await js(aiResult)).startsWith('The AI filled this in.'), 'and marked as an AI suggestion');

  board.text = 'sorry, I cannot help with that';
  check(await js('window.__t.click("#ask-ai") && window.__t.click(".menu-item", "Paste the AI")'), 'paste something that is not an answer');
  await waitFor('window.__t.text(document.querySelector("#editor .callout.is-error") || document.createElement("i")).includes("not the answer this needs")', 'it says so instead of filling anything in');
  check(await js(`${runCommand} === "python3 pasted.py"`), 'and leaves the fields alone');
  check(await js('window.__t.click("#editor .button", "Cancel")'), 'cancel the editor');
  check(main.getStore().list().find((p) => p.name === 'old-experiment').services[0].command === '', 'cancelling saves nothing');

  console.log('More menu and editor');
  await select('chat-app');
  check(await js('window.__t.click(".head-actions .button[aria-haspopup=menu]")'), 'open More');
  await waitFor('!document.querySelector("#menu").hidden', 'menu open');
  check((await js(menuLabelsNow)).includes(`Ask Claude for help in ${WORDS.terminal}`), 'the More menu offers AI help too');
  check((await js(menuLabelsNow))[0].startsWith('Open chat-app.localhost'), 'a project with several parts offers its name in the More menu');
  await shot('13-more-menu');
  check(await js('window.__t.click(".menu-item", "Edit how it runs")'), 'choose Edit');
  await waitFor('!!document.querySelector("#editor[open]")', 'editor open');
  await shot('14-editor');
  await js('document.querySelector("#editor .sheet-body").scrollTop = 99999');
  await shot('15-editor-bottom');
  check(await js('window.__t.click("#editor .button", "Cancel")'), 'cancel editor');

  console.log('Local names');
  const type = (selector, value) => js(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  const editCurrent = async () => {
    check(await js('window.__t.click(".head-actions .button[aria-haspopup=menu]") && window.__t.click(".menu-item", "Edit how it runs")'), 'choose Edit');
    await waitFor('!!document.querySelector("#editor[open]")', 'editor open');
  };
  await select('storefront');
  await editCurrent();
  check(await js('document.querySelector("#local-name").placeholder === "storefront" && document.querySelector("#use-local-name").checked'), 'the editor shows the automatic name, in use');
  await type('#local-name', 'http://My Shop.localhost/');
  await shot('15a-local-name');
  check(await js('window.__t.click("#editor .button.is-primary")'), 'save a name of one’s own');
  await waitFor('!!window.__t.find(".head-actions .button", "Open my-shop.localhost")', 'the Open button changes at once, without a restart');
  check(await openName('my-shop.localhost') === '200 <h1>storefront</h1>', 'the new name works');
  check((await openName('storefront.localhost')).startsWith('404'), 'the old one no longer does');

  await select('inventory-api');
  await editCurrent();
  await type('#local-name', 'my-shop');
  check(await js('window.__t.click("#editor .button.is-primary")'), 'try to save the same name for another project');
  await waitFor('window.__t.text(document.querySelector("#editor .callout.is-error") || document.createElement("i")).includes("already the local name of “storefront”")', 'the sheet says who has it');
  check(await js('window.__t.click("#editor .button", "Cancel")'), 'cancel editor');

  await select('storefront');
  await editCurrent();
  await type('#local-name', '');
  check(await js('document.querySelector("#use-local-name").click() || true'), 'untick the name');
  check(await js('window.__t.click("#editor .button.is-primary")'), 'save');
  await waitFor('!!window.__t.find(".head-actions .button", "Open localhost:' + PORTS.storefront + '")', 'the Open button goes back to localhost');
  await editCurrent();
  check(await js('document.querySelector("#use-local-name").click() || true'), 'tick it again');
  check(await js('window.__t.click("#editor .button.is-primary")'), 'save');
  await waitFor('!!window.__t.find(".head-actions .button", "Open storefront.localhost")', 'and to the name again');

  console.log('Pin to top');
  const rowNames = '[...document.querySelectorAll(".row .row-name")].map((el) => window.__t.text(el))';
  const groupLabels = '[...document.querySelectorAll(".group-label")].map((el) => window.__t.text(el))';
  const firstRowIsPinned = '!!document.querySelector(".row .row-pin") && document.querySelector(".row").contains(document.querySelector(".row-pin"))';
  await select('old-experiment'); // not running, and late in the alphabet: pinning must move it to the very top
  check((await js(rowNames))[0] !== 'old-experiment', 'the project is not at the top before pinning');
  check(await js('window.__t.click(".head-actions .button[aria-haspopup=menu]")'), 'open More');
  check(await js('window.__t.click(".menu-item", "Pin to top")'), 'choose Pin to top');
  await waitFor(`(${rowNames})[0] === "old-experiment"`, 'the pinned project moves to the top');
  check((await js(groupLabels))[0] === 'Pinned', `the top group is called Pinned (groups: ${(await js(groupLabels)).join(', ')})`);
  check(await js(firstRowIsPinned), 'the pinned row shows a pin mark');
  check(main.getStore().list().find((p) => p.name === 'old-experiment').pinned === true, 'the pin is saved');
  check(await js('document.querySelectorAll(".row").length === 6'), 'no project is listed twice');

  // Editing a pinned project and saving must keep the pin.
  check(await js('window.__t.click(".head-actions .button[aria-haspopup=menu]")'), 'open More again');
  check(await js('!!window.__t.find(".menu-item", "Unpin")'), 'the menu now offers Unpin');
  check(await js('window.__t.click(".menu-item", "Edit how it runs")'), 'choose Edit');
  await waitFor('!!document.querySelector("#editor[open]")', 'editor open');
  check(await js('window.__t.click("#editor .button.is-primary")'), 'save without changes');
  await waitFor('!document.querySelector("#editor[open]")', 'editor closed');
  await sleep(200);
  check(main.getStore().list().find((p) => p.name === 'old-experiment').pinned === true, 'still pinned after editing');

  // Right-click a row: the same menu, at the mouse.
  await js(`(() => {
    const row = [...document.querySelectorAll(".row")].find((r) => window.__t.text(r.querySelector(".row-name")) === "storefront");
    const box = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 60, clientY: box.top + 12 }));
    return true;
  })()`);
  await waitFor('!document.querySelector("#menu").hidden', 'right-click opens a menu');
  check(await js('window.__t.title() === "storefront"'), 'right-click also selects the project');
  const menuLabels = await js('[...document.querySelectorAll("#menu .menu-item")].map((el) => window.__t.text(el))');
  check(menuLabels.includes('Stop') && menuLabels.includes('Pin to top'), `right-click menu has Stop and Pin to top (${menuLabels.join(' | ')})`);
  check(await js('window.__t.click(".menu-item", "Pin to top")'), 'pin a running project by right-click');
  await waitFor(`(${rowNames}).slice(0, 2).join() === "old-experiment,storefront"`, 'two pinned projects, in alphabetical order');
  check((await js(groupLabels)).join() === 'Pinned,Running,Not running', `groups are Pinned, Running, Not running (${(await js(groupLabels)).join(', ')})`);
  const pinnedMenu = require('../src/main/tray.js').buildMenu(
    main.getStore().list().map((p) => ({ ...p, runtime: main.getRunner().snapshot(p) })).sort((a, b) => a.name.localeCompare(b.name)),
    {}, { supported: false, enabled: false }).template.map((i) => i.label || '-');
  check(pinnedMenu[1] === '●  storefront', `the menu bar menu lists the pinned running project first (${pinnedMenu.slice(0, 4).join(' | ')})`);
  check(pinnedMenu[pinnedMenu.indexOf('Run a project') + 1] === 'old-experiment', 'and the pinned idle project first among the rest');
  await shot('15b-pinned');

  // Right-click near the bottom edge: the menu must stay inside the window.
  await js(`(() => {
    const rows = document.querySelectorAll(".row");
    const row = rows[rows.length - 1];
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: window.innerHeight - 4 }));
    return true;
  })()`);
  await waitFor('!document.querySelector("#menu").hidden', 'menu open near the bottom');
  check(await js('document.querySelector("#menu").getBoundingClientRect().bottom <= window.innerHeight'), 'a menu opened at the bottom edge stays on screen');
  await shot('15c-context-menu');
  await js('document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })) && true');
  await waitFor('document.querySelector("#menu").hidden', 'clicking elsewhere closes the menu');

  // Unpin both again, so the rest of the run sees the usual list.
  for (const name of ['old-experiment', 'storefront']) {
    await select(name);
    check(await js('window.__t.click(".head-actions .button[aria-haspopup=menu]")'), `open More for ${name}`);
    check(await js('window.__t.click(".menu-item", "Unpin")'), `unpin ${name}`);
    await waitFor(`![...document.querySelectorAll(".row")].find((r) => window.__t.text(r.querySelector(".row-name")) === ${JSON.stringify(name)}).querySelector(".row-pin")`, `${name} is no longer pinned`);
  }
  check(!(await js(groupLabels)).includes('Pinned'), 'the Pinned group disappears when nothing is pinned');
  check(main.getStore().list().every((p) => !p.pinned), 'nothing is pinned in the saved list');

  console.log('Notes');
  await select('storefront');
  await js('(() => { const t = document.querySelector("#notes"); t.focus(); t.value = "Admin login: demo / demo. Needs the API running first."; t.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
  await sleep(900);
  const stored = main.getStore().list().find((p) => p.name === 'storefront');
  check(stored && stored.notes.startsWith('Admin login'), 'notes are saved');
  await select('chat-app');
  await select('storefront');
  check(await js('document.querySelector("#notes").value.startsWith("Admin login")'), 'notes come back after switching projects');
  check(await js('document.querySelector(".log").textContent.includes("VITE")'), 'output comes back after switching projects');
  await shot('16-notes');

  console.log('Search');
  await js('(() => { const s = document.querySelector("#search"); s.value = "api"; s.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
  await waitFor('document.querySelectorAll(".row").length === 1', 'filter leaves one project');
  await shot('17-search');
  await js('(() => { const s = document.querySelector("#search"); s.value = ""; s.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');

  console.log('Light and dark');
  nativeTheme.themeSource = 'light';
  await sleep(400);
  await shot('18-light-running');
  await select('old-experiment');
  await shot('19-light-needs-command');
  check(await js('window.__t.click(".callout .button", "Type the command")'), 'open editor from the callout');
  await waitFor('!!document.querySelector("#editor[open]")', 'editor open');
  await shot('20-light-editor');
  check(await js('window.__t.click("#editor .button", "Cancel")'), 'cancel editor');
  nativeTheme.themeSource = 'dark';
  await sleep(400);
  await select('chat-app');
  await shot('21-dark-running');
  nativeTheme.themeSource = 'system';

  console.log('Restart and stop');
  await select('storefront');
  check(await js('window.__t.click(".head-actions .button[aria-label=Restart]")'), 'click Restart');
  await sleep(300);
  await waitFor('!!window.__t.find(".head-actions .button", "Open storefront.localhost")', 'running again after restart');
  check(await portOpen(PORTS.storefront), 'server answers after restart');
  check(await js('window.__t.click(".button.is-stop")'), 'click Stop');
  await waitFor('!!document.querySelector(".button.is-run")', 'back to Run');
  check(!(await portOpen(PORTS.storefront)), 'the server is really gone after Stop');
  await shot('22-stopped-after-run');

  console.log('Stop all');
  check(await js('window.__t.click("#stop-all")'), 'click Stop all');
  await waitFor('document.querySelector("#sidebar-foot").hidden', 'nothing running');
  const still = [];
  for (const [name, port] of Object.entries(PORTS)) if (await portOpen(port)) still.push(name);
  check(still.length === 0, `no fixture server left running${still.length ? ` (still up: ${still.join(', ')})` : ''}`);
  check(main.getRunner().busyProjectIds().length === 0, 'runner reports nothing busy');

  const freeBy = Date.now() + 8000;
  while (main.getRouter().port && Date.now() < freeBy) await sleep(100);
  check(main.getRouter().port === null, 'with nothing running, the port of the local names is free again');

  console.log('Quit while something runs');
  await select('storefront');
  check(await js('window.__t.click(".button.is-run")'), 'click Run');
  await waitFor('!!window.__t.find(".head-actions .button", "Open storefront.localhost")', 'running before quit');
  quitWithRunning = true;

  console.log(problems.length ? `\n${problems.length} problem(s):\n  - ${problems.join('\n  - ')}` : '\nAll checks passed');
  console.log(`Screenshots: ${shotsDir}`);
}

// Never hang: if a step waits for something that does not come, stop everything and say so.
setTimeout(() => {
  console.log('\nFAIL the test ran out of time');
  try { if (main && main.getRunner()) main.getRunner().killAllNow(); } catch { /* exiting anyway */ }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  app.exit(1);
}, 300000).unref();

run()
  .catch((err) => { console.error(err); problems.push(String(err)); })
  .finally(async () => {
    if (quitWithRunning && !problems.length) {
      // Leave through the normal Quit path with a project still running: the app
      // itself must stop it. The caller checks afterwards that the port is closed.
      app.once('quit', () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
      return app.quit();
    }
    try { if (main && main.getRunner()) await main.getRunner().stopAll(); } catch { /* quitting anyway */ }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    app.exit(1);
  });
