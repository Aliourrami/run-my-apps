'use strict';
// The menu bar icon (on Windows and Linux, the icon in the tray near the clock):
// start a project in one click, or stop / open a running one.

const { Tray, Menu, nativeImage } = require('electron');

const isActive = (status) => status === 'running' || status === 'setup' || status === 'stopping';

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

/**
 * The menu as plain data, so it can be checked without a menu bar.
 * @param {object[]} projects  projects with their `runtime`
 * @param {object} actions     start, stop, restart, openUrl, show, stopAll, quit, setOpenAtLogin
 * @param {{supported: boolean, enabled: boolean}} login
 * @returns {{ title: string, template: object[] }}
 */
function buildMenu(projects, actions, login) {
  // Pinned projects come first in both halves; sort is stable, so the rest stay alphabetical.
  const pinnedFirst = (a, b) => Number(!!b.pinned) - Number(!!a.pinned);
  const active = projects.filter((p) => isActive(p.runtime.status)).sort(pinnedFirst);
  const idle = projects.filter((p) => !isActive(p.runtime.status)).sort(pinnedFirst);
  const template = [];

  template.push({
    label: active.length === 0 ? 'Nothing running' : active.length === 1 ? '1 project running' : `${active.length} projects running`,
    enabled: false,
  });
  for (const p of active) {
    const submenu = [];
    // The address the Open button uses, then the other way to the same project.
    for (const url of [p.runtime.openUrl, p.runtime.otherUrl].filter(Boolean)) {
      submenu.push({ label: `Open ${hostOf(url)}`, click: () => actions.openUrl(url) });
    }
    submenu.push(
      { label: 'Show Output', click: () => actions.show(p.id) },
      { type: 'separator' },
      { label: 'Restart', click: () => actions.restart(p.id) },
      { label: 'Stop', click: () => actions.stop(p.id) },
    );
    template.push({ label: `●  ${p.name}`, submenu });
  }

  if (idle.length) {
    template.push({ type: 'separator' }, { label: 'Run a project', enabled: false });
    for (const p of idle) {
      // One click starts it. A project without a run command opens in the window instead.
      const runnable = !p.missing && p.services.some((s) => s.command);
      template.push({
        label: `${p.runtime.status === 'crashed' ? '⚠︎ ' : ''}${p.name}`,
        click: () => (runnable ? actions.start(p.id) : actions.show(p.id)),
      });
    }
  }

  template.push({ type: 'separator' });
  if (active.length) template.push({ label: 'Stop All', click: () => actions.stopAll() });
  template.push({ label: 'Open Run My Apps', click: () => actions.show(null) });
  if (login.supported) {
    template.push({
      label: 'Open at Login', type: 'checkbox', checked: login.enabled,
      click: (item) => actions.setOpenAtLogin(item.checked),
    });
  }
  template.push({ type: 'separator' }, { label: 'Quit', click: () => actions.quit() });

  return { title: active.length ? ` ${active.length}` : '', template };
}

/**
 * @param {object} options
 * @param {string} options.iconPath            template PNG for the macOS menu bar, .ico on Windows, PNG on Linux
 * @param {() => object[]} options.getProjects projects with their `runtime`
 * @param {object} options.actions             see buildMenu
 * @param {() => {supported: boolean, enabled: boolean}} options.loginItem
 */
function createTray({ iconPath, getProjects, actions, loginItem }) {
  const mac = process.platform === 'darwin';
  const image = nativeImage.createFromPath(iconPath);
  if (mac) image.setTemplateImage(true);
  const tray = new Tray(image);
  tray.setToolTip('Run My Apps');
  // Windows opens the menu on a right-click only; a left-click should open it too.
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu());

  function update() {
    const { title, template } = buildMenu(getProjects(), actions, loginItem());
    // Only the macOS menu bar has room for a number next to the icon; elsewhere it goes in the tooltip.
    if (mac) tray.setTitle(title);
    else tray.setToolTip(title ? `Run My Apps: ${title.trim()} running` : 'Run My Apps');
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  /** A short message from the icon (Windows only; elsewhere nothing happens). */
  function notice(title, content) {
    if (process.platform === 'win32') tray.displayBalloon({ title, content, iconType: 'info' });
  }

  update();
  return { update, notice, destroy: () => tray.destroy(), isEmpty: () => image.isEmpty(), bounds: () => tray.getBounds() };
}

module.exports = { createTray, buildMenu };
