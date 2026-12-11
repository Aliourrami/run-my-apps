'use strict';
// Walks a folder looking for projects. Stops descending as soon as a folder
// is recognised as a project, so nested packages are not listed separately.

const fs = require('fs');
const path = require('path');
const { detectProject, looksLikeProject } = require('./detect');

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'venv', 'env', '__pycache__', 'Pods', 'DerivedData',
  'target', 'vendor', 'coverage', 'site-packages', 'Library', 'Applications', 'Pictures',
  'Music', 'Movies', 'Photos',
]);
const BUNDLE_SUFFIX = /\.(app|framework|bundle|photoslibrary|xcassets|lproj|pkg|dSYM|xcodeproj|xcworkspace|playground)$/i;

const MAX_DIRS = 6000;

/**
 * Returns a list of detected recipes under `root`, at most `maxDepth` folders deep.
 * `root` itself counts as a project when it has project files.
 * Folders listed in `exclude` are skipped entirely.
 */
async function scanFolder(root, { maxDepth = 3, exclude = [] } = {}) {
  const found = [];
  let visited = 0;
  const excluded = new Set(exclude.map((p) => path.resolve(p)));

  async function visit(dir, depth) {
    if (visited++ > MAX_DIRS || excluded.has(dir)) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable folder (permissions): skip it
    }
    const names = new Set(entries.map((e) => e.name));
    if (looksLikeProject(dir, names)) {
      found.push(detectProject(dir));
      return;
    }
    if (depth >= maxDepth) return;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      if (name.startsWith('.') || SKIP_DIRS.has(name) || BUNDLE_SUFFIX.test(name)) continue;
      await visit(path.join(dir, name), depth + 1);
    }
  }

  await visit(root, 0);
  found.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return found;
}

module.exports = { scanFolder };
