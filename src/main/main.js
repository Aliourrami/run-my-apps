'use strict';
// App lifecycle: the window, the menu bar icon, and the handlers the window calls.

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme, nativeImage, clipboard, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { fileURLToPath } = require('url');

const { Store } = require('./store');
const { Runner } = require('./runner');
const { detectProject, fillMissingCommand } = require('./detect');
const { scanFolder } = require('./scan');
const { resolveShellEnv, fallbackEnv } = require('./shellenv');
const ai = require('./ai');
const { createTray } = require('./tray');

const ASSETS = path.join(__dirname, '..', '..', 'assets');
const PAGE = path.join(__dirname, '..', 'renderer', 'index.html');

let win = null;
let tray = null;
let store = null;
let runner = null;
let shellEnv = fallbackEnv();
let quitting = false;
let pushTimer = null;
// `assistantDirs`, `openInTerminal`, `clipboard` and `home` exist for the UI test, which swaps in stand-ins.
const options = { confirmQuit: true, assistantDirs: null, openInTerminal: null, clipboard: null, home: null };

// ---------------------------------------------------------------- helpers

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function displayPath(p) {
  const home = options.home || os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

/** True for the folder holding this launcher's own source code. */
function isLauncherSource(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).name === 'run-my-apps';
  } catch {
    return false;
  }
}

function needsSetup(project, service) {
  if (!service.setup || !service.setupCheck) return false;
  return !fs.existsSync(path.resolve(project.path, service.cwd || '', service.setupCheck));
}

/** A project plus everything the window needs to draw it. */
function projectPayload(project) {
  return {
    ...project,
    displayPath: displayPath(project.path),
    missing: !isDir(project.path),
    services: project.services.map((s) => ({ ...s, needsSetup: needsSetup(project, s) })),
    runtime: runner.snapshot(project),
  };
}

function sortedProjects() {
  return [...store.list()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function loginItem() {
  // Registering a login item only makes sense for the packaged app, not for `npm start`.
  if (!app.isPackaged) return { supported: false, enabled: false };
  return { supported: true, enabled: app.getLoginItemSettings().openAtLogin };
}

// Looking for the assistants means checking a dozen folders, so the answer is kept for a while.
let assistantCache = { at: 0, list: [] };
function assistants() {
  if (Date.now() - assistantCache.at > 20000) {
    assistantCache = { at: Date.now(), list: ai.findAssistants(shellEnv, options.assistantDirs) };
  }
  return assistantCache.list;
}

function statePayload() {
  return {
    projects: sortedProjects().map(projectPayload),
    assistants: assistants().map((a) => ({ id: a.id, label: a.label })),
    documentsPath: app.getPath('documents'),
    documentsLabel: displayPath(app.getPath('documents')),
  };
}

/** Sends the current state to the window and the menu bar, at most once per tick burst. */
function pushState() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (win && !win.isDestroyed()) win.webContents.send('state', statePayload());
    if (tray) tray.update();
    refreshAppMenu();
  }, 40);
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function showWindow(projectId = null) {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (projectId) send('menu', 'select', projectId);
}

function openExternalUrl(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') shell.openExternal(parsed.href);
  } catch { /* not a URL: ignore */ }
}

// ---------------------------------------------------------------- project actions

function startProject(id) {
  const project = store.get(id);
  if (project) runner.start(project);
}

function stopProject(id) {
  return runner.stop(id, store.get(id));
}

async function restartProject(id) {
  const project = store.get(id);
  if (!project) return;
  await runner.stop(id, project);
  runner.start(project);
}

// ---------------------------------------------------------------- window

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Run My Apps',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1C1F25' : '#FAFBFC',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.loadFile(PAGE);
  win.once('ready-to-show', () => { if (!options.startHidden) win.show(); });

  // Closing the window keeps the app (and running projects) alive in the menu bar.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
}

function refreshAppMenu() {
  const login = loginItem();
  const menuAction = (action) => () => { showWindow(); send('menu', action); };
  const anyBusy = runner ? runner.busyProjectIds().length > 0 : false;
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        ...(login.supported ? [{
          label: 'Open at Login', type: 'checkbox', checked: login.enabled,
          click: (item) => setOpenAtLogin(item.checked),
        }, { type: 'separator' }] : []),
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Scan a Folder for Projects…', accelerator: 'CmdOrCtrl+Shift+O', click: menuAction('scan') },
        { label: 'Add a Project…', accelerator: 'CmdOrCtrl+N', click: menuAction('add') },
        { type: 'separator' },
        { label: 'Find a Project', accelerator: 'CmdOrCtrl+F', click: menuAction('find') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Project',
      submenu: [
        { label: 'Run', accelerator: 'CmdOrCtrl+R', click: menuAction('run') },
        { label: 'Stop', accelerator: 'CmdOrCtrl+.', click: menuAction('stop') },
        { label: 'Restart', accelerator: 'CmdOrCtrl+Shift+R', click: menuAction('restart') },
        { type: 'separator' },
        { label: 'Open in Browser', accelerator: 'CmdOrCtrl+O', click: menuAction('open') },
        { label: 'Show in Finder', click: menuAction('finder') },
        { type: 'separator' },
        { label: 'Edit How It Runs…', accelerator: 'CmdOrCtrl+E', click: menuAction('edit') },
        { label: 'Pin to Top or Unpin', accelerator: 'CmdOrCtrl+Shift+P', click: menuAction('pin') },
        { type: 'separator' },
        { label: 'Stop All', enabled: anyBusy, click: () => runner.stopAll() },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setOpenAtLogin(enabled) {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!enabled });
  pushState();
}

// ---------------------------------------------------------------- safety

/** True when a call comes from our own page in our own window, and from nowhere else. */
function fromOurWindow(event) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== win.webContents.mainFrame) return false;
  try { return fileURLToPath(frame.url) === PAGE; } catch { return false; }
}

function lockDown() {
  // The window only ever shows our own page: no other page, no new windows, nothing embedded.
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

/** The page needs no camera, microphone, location or anything of the kind. */
function denyPermissions() {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

const asId = (value) => (typeof value === 'string' && value.length <= 64 ? value : '');

/** The clipboard. Reading and writing it both take a moment, so both are awaited. */
const board = () => options.clipboard || clipboard;

// ---------------------------------------------------------------- handlers the window calls

function registerHandlers() {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    if (!fromOurWindow(event)) throw new Error('Not allowed');
    return fn(...args);
  });
  const projectOf = (id) => store.get(asId(id));

  handle('state:get', () => statePayload());

  handle('project:save', (project) => {
    if (!project || typeof project !== 'object' || typeof project.path !== 'string') throw new Error('Invalid project');
    if (!isDir(project.path)) throw new Error(`Folder not found: ${project.path}`);
    const saved = store.upsert(project);
    pushState();
    return projectPayload(saved);
  });

  handle('project:remove', async (id) => {
    const project = projectOf(id);
    if (!project) return false;
    id = project.id;
    const busy = runner.isBusy(id);
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Remove from List', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: `Remove “${project.name}” from Run My Apps?`,
      detail: busy
        ? 'It is running now and will be stopped. The project’s files stay where they are.'
        : 'The project’s files stay where they are.',
    });
    if (response !== 0) return false;
    await runner.stop(id, project);
    runner.forget(id);
    store.remove(id);
    pushState();
    return true;
  });

  handle('project:notes', (id, notes) => { store.setNotes(asId(id), notes); });

  handle('project:pin', (id, pinned) => {
    store.setPinned(asId(id), pinned);
    pushState();
  });

  handle('project:detect', (folder) => {
    if (typeof folder !== 'string' || !isDir(folder)) throw new Error('Folder not found');
    return { ...detectProject(folder), displayPath: displayPath(folder), alreadyAdded: store.hasPath(folder) };
  });

  // An installed assistant reads the folder and suggests how to run it. Nothing is saved or run here.
  handle('project:figure-out', (folder, assistantId) => {
    if (typeof folder !== 'string' || !isDir(folder)) return { error: 'Folder not found' };
    const assistant = assistants().find((a) => a.id === assistantId) || null;
    return ai.figureOut(folder, shellEnv, assistant);
  });

  // The same question for any other AI: copied, to be pasted wherever the user likes.
  handle('ai:copy-question', async (folder) => {
    if (typeof folder !== 'string' || !isDir(folder)) throw new Error('Folder not found');
    await board().writeText(ai.questionFor(folder));
    return true;
  });

  // The AI's reply, copied by the user, read back from the clipboard.
  handle('ai:paste-answer', async (folder) => {
    if (typeof folder !== 'string' || !isDir(folder)) return { error: 'Folder not found' };
    const pasted = await board().readText();
    return ai.recipeFromAnswer(folder, String(pasted || '').slice(0, 200000));
  });

  const problemOf = (project, serviceId, forChat) => ai.problemText({
    project,
    runtime: runner.snapshot(project),
    logOf: (sid) => runner.getLog(project.id, sid),
    serviceId: asId(serviceId),
    forChat,
  });

  handle('help:copy', async (id, serviceId) => {
    const project = projectOf(id);
    if (!project) return false;
    await board().writeText(problemOf(project, serviceId, true));
    return true;
  });

  // Opens an installed assistant in Terminal, in the project folder, with the problem as its first message.
  handle('help:terminal', (id, serviceId, assistantId) => {
    const project = projectOf(id);
    const assistant = assistants().find((a) => a.id === assistantId);
    if (!project || !assistant) throw new Error('That assistant is not installed on this Mac');
    if (!isDir(project.path)) throw new Error(`Folder not found: ${project.path}`);
    const script = ai.writeHandoff(path.join(app.getPath('userData'), 'help'), assistant, project.path, problemOf(project, serviceId, false));
    if (options.openInTerminal) options.openInTerminal(script);
    else spawn('/usr/bin/open', ['-a', 'Terminal', script], { stdio: 'ignore' });
    return true;
  });

  handle('pick:folder', async (title) => {
    const result = await dialog.showOpenDialog(win, {
      title: typeof title === 'string' ? title : 'Choose a folder',
      defaultPath: app.getPath('documents'),
      properties: ['openDirectory'],
      buttonLabel: 'Choose',
    });
    if (result.canceled || !result.filePaths.length) return null;
    return { path: result.filePaths[0], displayPath: displayPath(result.filePaths[0]) };
  });

  handle('scan:run', async (root) => {
    if (typeof root !== 'string' || !isDir(root)) throw new Error('Folder not found');
    const recipes = await scanFolder(root);
    return recipes
      .filter((r) => !isLauncherSource(r.path))
      .map((r) => ({ ...r, displayPath: displayPath(r.path), alreadyAdded: store.hasPath(r.path) }));
  });

  handle('scan:import', (recipes) => {
    if (!Array.isArray(recipes)) return [];
    const added = [];
    for (const recipe of recipes) {
      if (!recipe || typeof recipe.path !== 'string' || !isDir(recipe.path) || store.hasPath(recipe.path)) continue;
      added.push(store.upsert(recipe).id);
    }
    pushState();
    return added;
  });

  handle('run:start', (id) => startProject(asId(id)));
  handle('run:stop', (id) => stopProject(asId(id)));
  handle('run:restart', (id) => restartProject(asId(id)));
  handle('run:setup', (id) => {
    const project = projectOf(id);
    if (project && !runner.isBusy(project.id)) runner.runSetup(project);
  });
  handle('run:stop-all', () => runner.stopAll());
  handle('log:get', (id, serviceId) => runner.getLog(String(id), String(serviceId)));

  handle('open:url', (url) => openExternalUrl(url));
  handle('open:folder', (id) => {
    const project = projectOf(id);
    if (project && isDir(project.path)) shell.openPath(project.path);
  });
  handle('open:terminal', (id) => {
    const project = projectOf(id);
    if (project && isDir(project.path)) spawn('/usr/bin/open', ['-a', 'Terminal', project.path], { stdio: 'ignore' });
  });
  handle('copy:text', async (text) => { await board().writeText(String(text || '').slice(0, 2000000)); });
}

// ---------------------------------------------------------------- lifecycle

async function boot() {
  denyPermissions();
  shellEnv = await resolveShellEnv();
  store = new Store(path.join(app.getPath('userData'), 'projects.json'));
  // Projects saved without a run command get a second look: this version may recognise them now.
  for (const project of [...store.list()]) {
    const filled = fillMissingCommand(project);
    if (filled) store.upsert(filled);
  }
  runner = new Runner({ getEnv: () => shellEnv });

  runner.on('state', () => pushState());
  runner.on('log', (projectId, serviceId, text) => send('log', projectId, serviceId, text));
  runner.on('reset', (projectId, serviceId) => send('log:reset', projectId, serviceId));

  registerHandlers();
  refreshAppMenu();
  createWindow();

  const dockIcon = path.join(ASSETS, 'icon.png');
  if (!app.isPackaged && app.dock && fs.existsSync(dockIcon)) app.dock.setIcon(nativeImage.createFromPath(dockIcon));

  const trayIcon = path.join(ASSETS, 'trayTemplate.png');
  if (fs.existsSync(trayIcon)) {
    tray = createTray({
      iconPath: trayIcon,
      getProjects: () => sortedProjects().map(projectPayload),
      loginItem,
      actions: {
        start: (id) => startProject(id),
        stop: (id) => stopProject(id),
        restart: (id) => restartProject(id),
        openUrl: openExternalUrl,
        show: (id) => showWindow(id),
        stopAll: () => runner.stopAll(),
        setOpenAtLogin,
        quit: () => app.quit(),
      },
    });
  }
}

// The finished app is not something other programs get to drive from outside.
const driven = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk']
  .some((name) => app.commandLine.hasSwitch(name));

if ((app.isPackaged && driven) || !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  lockDown();
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('window-all-closed', () => { /* stay alive in the menu bar */ });

  app.on('before-quit', (event) => {
    if (quitting || !runner) { quitting = true; return; }
    const busy = runner.busyProjectIds();
    if (!busy.length) { quitting = true; return; }

    event.preventDefault();
    if (options.confirmQuit) {
      const first = store.get(busy[0]);
      const choice = dialog.showMessageBoxSync({
        type: 'question',
        buttons: ['Stop and Quit', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: busy.length === 1 && first ? `“${first.name}” is still running` : `${busy.length} projects are still running`,
        detail: 'Quitting stops everything that was started from here.',
      });
      if (choice !== 0) return;
    }
    quitting = true;
    const giveUp = new Promise((resolve) => setTimeout(resolve, 8000));
    Promise.race([runner.stopAll(), giveUp]).finally(() => {
      runner.killAllNow();
      app.quit();
    });
  });

  app.whenReady().then(boot);
}

// Used by the UI test driver in scripts/; not part of the app's behaviour.
module.exports = {
  options,
  getWindow: () => win,
  getRunner: () => runner,
  getStore: () => store,
  getTray: () => tray,
};
