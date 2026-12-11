'use strict';
// Opening a terminal window: in a project folder, or to hand a problem over to an AI assistant.
//   macOS    Terminal, through `open -a Terminal`.
//   Windows  PowerShell in a window of its own (Windows 11 shows it in Windows Terminal).
//   Linux    the desktop's own terminal app, or the first common one that is installed.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

/** A program that ships with Windows, by its full path so that nothing on PATH can stand in for it. */
function windowsTool(...parts) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts);
}

const POWERSHELL = () => windowsTool('WindowsPowerShell', 'v1.0', 'powershell.exe');

/** A PowerShell string that is taken exactly as written: nothing inside it is expanded. */
function psQuote(text) {
  return `'${String(text).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

/**
 * How to run a PowerShell script without a window of its own and without a script
 * file, so Windows' rule against running script files does not get in the way:
 * the script is passed encoded, which also means no character in it is read by a shell.
 */
function powershellLaunch(script) {
  return {
    file: POWERSHELL(),
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    options: { windowsHide: true, stdio: 'ignore' },
  };
}

// Linux terminal apps, each with how to start it in a folder and how to run a command in it.
const LINUX_TERMINALS = [
  { bin: 'gnome-terminal', desktop: /gnome|unity|budgie|cinnamon/i, folder: (d) => [`--working-directory=${d}`], run: (c) => ['--', ...c] },
  { bin: 'ptyxis', desktop: /gnome/i, folder: (d) => [`--working-directory=${d}`], run: (c) => ['--', ...c] },
  { bin: 'konsole', desktop: /kde|plasma/i, folder: (d) => ['--workdir', d], run: (c) => ['-e', ...c] },
  { bin: 'xfce4-terminal', desktop: /xfce/i, folder: (d) => [`--working-directory=${d}`], run: (c) => ['-x', ...c] },
  { bin: 'mate-terminal', desktop: /mate/i, folder: (d) => [`--working-directory=${d}`], run: (c) => ['-x', ...c] },
  { bin: 'lxterminal', desktop: /lxde|lxqt/i, folder: (d) => [`--working-directory=${d}`], run: (c) => ['-e', ...c] },
  { bin: 'x-terminal-emulator', folder: () => [], run: (c) => ['-e', ...c] },
  { bin: 'kitty', folder: (d) => ['--directory', d], run: (c) => c },
  { bin: 'alacritty', folder: (d) => ['--working-directory', d], run: (c) => ['-e', ...c] },
  { bin: 'xterm', folder: () => [], run: (c) => ['-e', ...c] },
];

function onPath(env, bin) {
  for (const dir of String(env.PATH || '').split(':').filter(Boolean)) {
    const file = path.join(dir, bin);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

/** The terminal app to use on Linux: the desktop's own first, then any common one. */
function linuxTerminal(env) {
  const desktop = String(env.XDG_CURRENT_DESKTOP || process.env.XDG_CURRENT_DESKTOP || '');
  const ordered = [
    ...LINUX_TERMINALS.filter((t) => t.desktop && t.desktop.test(desktop)),
    ...LINUX_TERMINALS.filter((t) => !t.desktop || !t.desktop.test(desktop)),
  ];
  for (const terminal of ordered) {
    const file = onPath(env, terminal.bin);
    if (file) return { ...terminal, file };
  }
  return null;
}

const NO_TERMINAL = 'No terminal app was found. Install one (for example GNOME Terminal or Konsole), or copy the text and paste it yourself.';

function launch({ file, args, options = {} }) {
  // On Linux the terminal app gets a session of its own, so it stays open after this app quits.
  const child = spawn(file, args, { stdio: 'ignore', detached: process.platform === 'linux', ...options });
  child.on('error', () => { /* nothing more to do: the window simply does not open */ });
  child.unref();
}

/** Opens a terminal window in `dir`. Throws with a plain message when there is no terminal app. */
function openFolder(dir, env = process.env) {
  if (process.platform === 'darwin') return launch({ file: '/usr/bin/open', args: ['-a', 'Terminal', dir] });
  if (process.platform === 'win32') return launch(powershellLaunch(`Start-Process -FilePath ${psQuote(POWERSHELL())} -WorkingDirectory ${psQuote(dir)}`));
  const terminal = linuxTerminal(env);
  if (!terminal) throw new Error(NO_TERMINAL);
  return launch({ file: terminal.file, args: terminal.folder(dir), options: { cwd: dir, env } });
}

/**
 * How a hand-over script from ai.writeHandoff is started on this system, as
 * { file, args, options }. On Linux this needs a terminal app; null when there is none.
 */
function handoffLaunch(script, env = process.env) {
  if (process.platform === 'darwin') return { file: '/usr/bin/open', args: ['-a', 'Terminal', script] };
  if (process.platform === 'win32') return powershellLaunch(fs.readFileSync(script, 'utf8'));
  const terminal = linuxTerminal(env);
  if (!terminal) return null;
  return { file: terminal.file, args: terminal.run(['/bin/sh', script]), options: { cwd: path.dirname(script), env } };
}

/** Opens the hand-over script in a terminal window. Throws with a plain message when that is not possible. */
function openHandoff(script, env = process.env) {
  const plan = handoffLaunch(script, env);
  if (!plan) throw new Error(NO_TERMINAL);
  launch(plan);
}

module.exports = { openFolder, openHandoff, handoffLaunch, powershellLaunch, linuxTerminal };
