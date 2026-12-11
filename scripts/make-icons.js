'use strict';
// Draws the app icon and the menu bar icon from SVG and writes the PNG, ICO and
// ICNS files into assets/. Run with: npm run icons (the ICNS file needs a Mac).

const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ASSETS = path.join(__dirname, '..', 'assets');

// A dark control panel with one lit "run" lamp and two idle ones: several apps, one running.
const APP_ICON = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2B303A"/>
      <stop offset="1" stop-color="#14171C"/>
    </linearGradient>
    <linearGradient id="go" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4BE3A8"/>
      <stop offset="1" stop-color="#17B57C"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000" flood-opacity="0.35"/>
    </filter>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="26"/>
    </filter>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#panel)" filter="url(#shadow)"/>
  <rect x="103" y="103" width="818" height="818" rx="183" fill="none" stroke="#FFFFFF" stroke-opacity="0.09" stroke-width="6"/>
  <path d="M420 316 L420 620 Q420 652 448 636 L700 492 Q728 468 700 444 L448 300 Q420 284 420 316 Z" fill="#2FC98F" opacity="0.55" filter="url(#glow)"/>
  <path d="M420 316 L420 620 Q420 652 448 636 L700 492 Q728 468 700 444 L448 300 Q420 284 420 316 Z" fill="url(#go)"/>
  <circle cx="392" cy="770" r="34" fill="#2FC98F"/>
  <circle cx="392" cy="770" r="54" fill="#2FC98F" opacity="0.22"/>
  <circle cx="512" cy="770" r="30" fill="none" stroke="#6B7483" stroke-width="9"/>
  <circle cx="632" cy="770" r="30" fill="none" stroke="#6B7483" stroke-width="9"/>
</svg>`;

// Menu bar icons are "template" images: black shapes, macOS tints them for light and dark bars.
const TRAY_ICON = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect x="3.5" y="3.5" width="25" height="25" rx="7" fill="none" stroke="#000" stroke-width="2.6"/>
  <path d="M13 10.6 L13 21.4 Q13 22.8 14.2 22.1 L22.6 17 Q23.7 16 22.6 15 L14.2 9.9 Q13 9.2 13 10.6 Z" fill="#000"/>
</svg>`;

/**
 * An .ico file (Windows) holding the given PNG images. Since Windows Vista an icon
 * entry may simply be a PNG, so no other format is needed.
 */
function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, at); // 0 stands for 256
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2); // no palette
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4); // colour planes
    header.writeUInt16LE(32, at + 6); // bits per pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

// Renders the SVG in an off-screen window and resolves with PNG bytes of exactly size x size.
function render(svg, size) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: size, height: size, show: false, frame: false, transparent: true, useContentSize: true,
      webPreferences: { offscreen: true },
    });
    let loaded = false;
    let latest = null;
    let settle = null;
    const giveUp = setTimeout(() => { win.destroy(); reject(new Error(`Nothing was drawn for the ${size}px icon`)); }, 10000);
    const finish = () => {
      clearTimeout(giveUp);
      const { width } = latest.getSize();
      const image = width === size ? latest : latest.resize({ width: size, height: size, quality: 'best' });
      const png = image.toPNG();
      win.destroy();
      if (!png.length) return reject(new Error(`The ${size}px icon came out empty`));
      resolve(png);
    };
    // Off-screen windows hand over each drawn frame; keep the last one after the page has loaded.
    win.webContents.on('paint', (_event, _dirty, image) => {
      if (!loaded || image.isEmpty()) return;
      latest = image;
      clearTimeout(settle);
      settle = setTimeout(finish, 200);
    });
    win.webContents.once('did-finish-load', () => {
      loaded = true;
      win.webContents.invalidate();
    });
    const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
    const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">${sized}</body></html>`;
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
}

if (app.dock) app.dock.hide();
// Each icon uses a throwaway window; closing one must not end the script.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  fs.mkdirSync(ASSETS, { recursive: true });

  fs.writeFileSync(path.join(ASSETS, 'trayTemplate.png'), await render(TRAY_ICON, 16));
  fs.writeFileSync(path.join(ASSETS, 'trayTemplate@2x.png'), await render(TRAY_ICON, 32));
  fs.writeFileSync(path.join(ASSETS, 'icon.png'), await render(APP_ICON, 1024));

  // Windows and Linux show the app icon itself in the tray: their trays are not tinted like the macOS menu bar.
  fs.writeFileSync(path.join(ASSETS, 'tray.png'), await render(APP_ICON, 32));
  const icoImages = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) icoImages.push({ size, png: await render(APP_ICON, size) });
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), ico(icoImages));

  if (process.platform !== 'darwin') {
    console.log('Icons written to', ASSETS, '(icon.icns can only be made on a Mac and was left as it is)');
    return app.quit();
  }
  const iconset = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rma-icon-')), 'icon.iconset');
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), await render(APP_ICON, size));
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}@2x.png`), await render(APP_ICON, size * 2));
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(ASSETS, 'icon.icns')]);
  fs.rmSync(path.dirname(iconset), { recursive: true, force: true });

  console.log('Icons written to', ASSETS);
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
