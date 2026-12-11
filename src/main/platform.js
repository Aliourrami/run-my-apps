'use strict';
// The few things that differ between macOS, Windows and Linux, kept in one place:
// how a command line is quoted, where a Python virtual environment keeps its
// interpreter, and the words the app uses for the computer and its tools.

let forced = null;

/** 'darwin', 'win32' or 'linux' (any other Unix is treated like Linux). */
function current() {
  return forced || process.platform;
}

/** Makes the app act as if it were on another system until called again with null. Tests only. */
function force(platform) {
  forced = platform;
}

/**
 * Runs `fn` as if the app were on another system. Only the tests use this, so the
 * recipes for all three systems can be checked on any one of them.
 */
function withPlatform(platform, fn) {
  const saved = forced;
  forced = platform;
  try { return fn(); } finally { forced = saved; }
}

const isWindows = (p = current()) => p === 'win32';
const isMac = (p = current()) => p === 'darwin';

/** Plain words for the computer and its tools, used in the window and in questions for an AI. */
function words(p = current()) {
  if (isWindows(p)) {
    return {
      id: 'win32', computer: 'Windows PC', system: 'Windows', shell: 'cmd.exe',
      terminal: 'a terminal window', fileManager: 'File Explorer', showFolder: 'Show in File Explorer',
      openTerminal: 'Open a Terminal Window Here',
    };
  }
  if (isMac(p)) {
    return {
      id: 'darwin', computer: 'Mac', system: 'macOS', shell: 'zsh',
      terminal: 'Terminal', fileManager: 'Finder', showFolder: 'Show in Finder',
      openTerminal: 'Open in Terminal',
    };
  }
  return {
    id: 'linux', computer: 'Linux computer', system: 'Linux', shell: 'bash',
    terminal: 'a terminal window', fileManager: 'the file manager', showFolder: 'Show in File Manager',
    openTerminal: 'Open a Terminal Window Here',
  };
}

// ---------------------------------------------------------------- Python

/** Path parts of the interpreter inside a virtual environment. */
function venvPythonParts(p = current()) {
  return isWindows(p) ? ['Scripts', 'python.exe'] : ['bin', 'python'];
}

/** The interpreter inside a virtual environment, as written in a command. */
function venvPython(venv, p = current()) {
  return [venv, ...venvPythonParts(p)].join(isWindows(p) ? '\\' : '/');
}

/** The Python that comes with the system, before any virtual environment exists. */
function systemPython(p = current()) {
  return isWindows(p) ? 'python' : 'python3';
}

// ---------------------------------------------------------------- command lines

/** One word of a command line, quoted only when it needs to be. */
function quote(token, p = current()) {
  const text = String(token);
  if (isWindows(p)) {
    // cmd.exe has no single quotes; double quotes keep spaces and & | < > ^ ( ) together.
    if (/^[A-Za-z0-9_@+=:,./\\-]+$/.test(text)) return text;
    // Programs read \" as a quote mark inside the word, so backslashes that come right before
    // a quote mark, or before the closing quote (C:\ for instance), are doubled.
    const inner = text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
    return `"${inner}"`;
  }
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** `command` with a setting such as PORT=5000 given to it. */
function withSetting(name, value, command, p = current()) {
  if (isWindows(p)) return `set "${name}=${String(value).replace(/"/g, '')}" && ${command}`;
  return `${name}=${quote(value, p)} ${command}`;
}

/** `command`, run in another folder. */
function inFolder(dir, command, p = current()) {
  return isWindows(p) ? `cd /d ${quote(dir, p)} && ${command}` : `cd ${quote(dir, p)} && ${command}`;
}

module.exports = {
  current, force, withPlatform, isWindows, isMac, words,
  venvPythonParts, venvPython, systemPython,
  quote, withSetting, inFolder,
};
