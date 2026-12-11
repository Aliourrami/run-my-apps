'use strict';
// The only bridge between the window and the main process. The window gets
// named functions, never raw access to Node or to arbitrary IPC channels.

const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const EVENTS = new Set(['state', 'log', 'log:reset', 'menu']);

contextBridge.exposeInMainWorld('launcher', {
  getState: call('state:get'),

  saveProject: call('project:save'),
  removeProject: call('project:remove'),
  setNotes: call('project:notes'),
  setPinned: call('project:pin'),
  detectProject: call('project:detect'),
  figureOut: call('project:figure-out'),
  copyQuestion: call('ai:copy-question'),
  pasteAnswer: call('ai:paste-answer'),
  copyProblem: call('help:copy'),
  helpInTerminal: call('help:terminal'),

  pickFolder: call('pick:folder'),
  scan: call('scan:run'),
  importProjects: call('scan:import'),

  start: call('run:start'),
  stop: call('run:stop'),
  restart: call('run:restart'),
  runSetup: call('run:setup'),
  stopAll: call('run:stop-all'),
  getLog: call('log:get'),

  openUrl: call('open:url'),
  openFolder: call('open:folder'),
  openTerminal: call('open:terminal'),
  copyText: call('copy:text'),

  /** Subscribes to a main-process event; returns a function that unsubscribes. */
  on(event, handler) {
    if (!EVENTS.has(event)) throw new Error(`Unknown event: ${event}`);
    const listener = (_e, ...args) => handler(...args);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
});
