'use strict';
// The list of projects and a few settings, kept in one JSON file.

const fs = require('fs');
const path = require('path');
const { newId } = require('./detect');
const { cleanLocalName } = require('./names');

// Generous upper limits, so that a damaged or hostile file cannot make the list unusable.
const MAX_PARTS = 12;
const MAX_COMMAND = 4000;
const MAX_NOTES = 100000;

const text = (value, max) => String(value || '').slice(0, max);
const idOf = (value) => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : newId());

function cleanService(s) {
  const port = Number(s && s.port);
  const env = {};
  if (s && s.env && typeof s.env === 'object') {
    for (const [k, v] of Object.entries(s.env).slice(0, 100)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = text(v, MAX_COMMAND);
    }
  }
  return {
    id: idOf(s && s.id),
    name: text(s && s.name, 80).trim() || 'App',
    command: text(s && s.command, MAX_COMMAND).trim(),
    cwd: text(s && s.cwd, 400).trim().replace(/^\.?\/+/, ''),
    setup: text(s && s.setup, MAX_COMMAND).trim(),
    setupCheck: text(s && s.setupCheck, 400).trim(),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null,
    env,
  };
}

/** Accepts anything shaped roughly like a project and returns a well-formed one. */
function cleanProject(p) {
  const services = Array.isArray(p.services) && p.services.length
    ? p.services.slice(0, MAX_PARTS).map(cleanService)
    : [cleanService({})];
  const url = text(p.url, 500).trim();
  return {
    id: idOf(p.id),
    name: text(p.name || path.basename(String(p.path || '')) || 'Project', 120).trim() || 'Project',
    path: text(p.path, 2000),
    type: text(p.type || 'unknown', 40),
    framework: text(p.framework, 120),
    services,
    // Only web addresses are ever opened.
    url: /^https?:\/\//i.test(url) ? url : '',
    // The name before ".localhost". Empty means one made from the project's title.
    localName: cleanLocalName(text(p.localName, 500)),
    // Whether Open uses that name. null means the user has not said (see opensWithName).
    useLocalName: typeof p.useLocalName === 'boolean' ? p.useLocalName : null,
    notes: text(p.notes, MAX_NOTES),
    pinned: !!p.pinned,
    uncertain: !!p.uncertain,
    reason: text(p.reason, 400),
    addedAt: Number(p.addedAt) || Date.now(),
  };
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, projects: [], settings: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && Array.isArray(raw.projects)) {
        this.data.projects = raw.projects.filter((p) => p && p.path).map(cleanProject);
        this.data.settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
      }
    } catch (err) {
      // No file yet is normal. A corrupt file is kept aside rather than overwritten.
      if (err.code !== 'ENOENT') {
        try { fs.renameSync(file, `${file}.broken-${Date.now()}`); } catch { /* nothing to keep */ }
      }
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    // The list can hold keys typed into a part's settings, so only this user may read it.
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.data.projects;
  }

  get(id) {
    return this.data.projects.find((p) => p.id === id) || null;
  }

  hasPath(folder) {
    const target = path.resolve(folder);
    return this.data.projects.some((p) => path.resolve(p.path) === target);
  }

  /** Adds or replaces a project and returns the stored copy. */
  upsert(project) {
    const clean = cleanProject(project);
    const index = this.data.projects.findIndex((p) => p.id === clean.id);
    if (index === -1) {
      this.data.projects.push(clean);
    } else {
      const before = this.data.projects[index];
      // Saving an edit that says nothing about the pin leaves the pin as it was.
      const pinned = project.pinned === undefined ? before.pinned : clean.pinned;
      this.data.projects[index] = { ...clean, pinned, addedAt: before.addedAt };
    }
    this._save();
    return this.get(clean.id);
  }

  setNotes(id, notes) {
    const project = this.get(id);
    if (!project) return;
    project.notes = text(notes, MAX_NOTES);
    this._save();
  }

  /** Pinned projects are kept at the top of the list and of the menu bar menu. */
  setPinned(id, pinned) {
    const project = this.get(id);
    if (!project) return;
    project.pinned = !!pinned;
    this._save();
  }

  /** Removes the project from the list. Never touches the project's files. */
  remove(id) {
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    this._save();
  }

  setting(key, fallback = null) {
    return key in this.data.settings ? this.data.settings[key] : fallback;
  }

  setSetting(key, value) {
    this.data.settings[key] = value;
    this._save();
  }
}

module.exports = { Store, cleanProject };
