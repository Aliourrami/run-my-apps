'use strict';
// The window: a list of projects on the left, the selected project on the right.
// All text from projects and their output goes in through textContent, never innerHTML.

(() => {
  const api = window.launcher;
  const $ = (selector, root = document) => root.querySelector(selector);

  // ---------------------------------------------------------------- small DOM helpers

  /** h('div', { class: 'x', onclick: fn }, child, 'text') */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined) continue;
      if (key === 'class') el.className = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key.startsWith('aria-') || key === 'role' || key === 'for') el.setAttribute(key, String(value));
      else el[key] = value;
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child.nodeType ? child : String(child));
    }
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    play: { fill: 'M5 3.6v8.8a.6.6 0 0 0 .92.5l6.9-4.4a.6.6 0 0 0 0-1L5.92 3.1A.6.6 0 0 0 5 3.6z' },
    stop: { fill: 'M4.6 4h6.8a.6.6 0 0 1 .6.6v6.8a.6.6 0 0 1-.6.6H4.6a.6.6 0 0 1-.6-.6V4.6a.6.6 0 0 1 .6-.6z' },
    plus: { stroke: 'M8 3.2v9.6M3.2 8h9.6' },
    restart: { stroke: 'M12.6 8a4.6 4.6 0 1 1-1.5-3.4M12.8 2.6v2.6h-2.6' },
    more: { fill: 'M3.5 6.75a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zm4.5 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zm4.5 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5z' },
    pin: { fill: 'M9.8 1.9l4.3 4.3-1 1-.9-.3-2.5 2.5.3 2.6-1 1-2.7-2.7-3.4 3.4-.7-.7 3.4-3.4-2.7-2.7 1-1 2.6.3L9 3.7l-.3-.9z' },
  };

  function icon(name, size = 16) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    const def = ICONS[name];
    if (def.fill) {
      path.setAttribute('d', def.fill);
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('d', def.stroke);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.6');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    return svg;
  }

  function lamp(status, large = false) {
    return h('span', { class: `lamp${large ? ' is-large' : ''}`, dataset: { status } });
  }

  let toastTimer = null;
  function toast(message, { error = false } = {}) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('is-error', error);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, error ? 7000 : 3200);
  }

  /** The message of a failed API call, without the technical words around it. */
  function plainError(err) {
    return String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  /** Runs an API call and shows a toast instead of failing silently. */
  async function attempt(promise) {
    try {
      return await promise;
    } catch (err) {
      toast(plainError(err), { error: true });
      return undefined;
    }
  }

  // ---------------------------------------------------------------- state

  // `assistants` are the AI tools found on this computer that the app can ask by itself: [{ id, label }].
  // `system` holds the words for this computer, such as "Mac" and "Show in Finder" (see platform.js).
  const state = {
    projects: [], assistants: [], localNames: true, documentsPath: '', documentsLabel: '~/Documents', loaded: false,
    system: { id: '', computer: 'computer', terminal: 'a terminal window', showFolder: 'Show in Folder', openTerminal: 'Open a Terminal Window Here' },
  };
  const words = () => state.system;
  let selectedId = localStorage.getItem('selected');
  let filter = '';
  const activePart = new Map(); // project id -> id of the part whose output is on screen

  const isActive = (status) => status === 'running' || status === 'setup' || status === 'stopping';
  const STATUS_TEXT = {
    stopped: 'Not running',
    setup: 'Setting up',
    running: 'Running',
    stopping: 'Stopping',
    crashed: 'Stopped unexpectedly',
  };

  function current() {
    return state.projects.find((p) => p.id === selectedId) || null;
  }

  function hostOf(url) {
    try { return new URL(url).host; } catch { return url; }
  }

  /** "~/Documents" -> "Documents": the short name people use for a folder. */
  function folderName(label) {
    return String(label).split(/[\\/]/).filter(Boolean).pop() || label;
  }

  function kindOf(project) {
    if (project.missing) return { text: 'Folder is missing', warning: true };
    if (!project.services.some((s) => s.command)) return { text: 'Needs a run command', warning: true };
    if (project.services.length > 1) return { text: `${project.services.length} parts` };
    return { text: project.framework || 'Project' };
  }

  function select(id) {
    if (id === selectedId) return;
    selectedId = id;
    if (id) localStorage.setItem('selected', id);
    render();
  }

  function toggleRun(project) {
    if (isActive(project.runtime.status)) attempt(api.stop(project.id));
    else attempt(api.start(project.id));
  }

  /** The assistant used last time, when it is still installed; otherwise the first one found. */
  function preferredAssistant() {
    const last = localStorage.getItem('assistant');
    return state.assistants.find((a) => a.id === last) || state.assistants[0] || null;
  }

  /**
   * Ways to get an AI to look at a project that will not start. Each one hands over
   * the run commands and the last output of the part on screen.
   */
  function helpItems(project) {
    const part = activeService(project);
    const items = state.assistants.map((assistant) => ({
      label: `Ask ${assistant.label} for help in ${words().terminal}`,
      action: async () => {
        localStorage.setItem('assistant', assistant.id);
        const opened = await attempt(api.helpInTerminal(project.id, part.id, assistant.id));
        if (opened) toast(`${assistant.label} is opening in ${words().terminal}, in this project, with the problem written out`);
      },
    }));
    items.push({
      label: 'Copy a help request for any AI',
      action: async () => {
        const copied = await attempt(api.copyProblem(project.id, part.id));
        if (copied) toast('Copied: the run commands, the last output and the project’s key files. Paste it into any AI.');
      },
    });
    return items;
  }

  // After pinning, the row jumps to another place in the list; this says which row to scroll to.
  let reveal = null;

  async function togglePin(project) {
    const pinned = !project.pinned;
    reveal = { id: project.id, pinned };
    await attempt(api.setPinned(project.id, pinned));
    toast(pinned ? `${project.name} is pinned to the top` : `${project.name} is no longer pinned`);
  }

  // ---------------------------------------------------------------- popup menu

  const menuEl = $('#menu');
  let menuAnchor = null;
  let menuAtMouse = false;

  function closeMenu() {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    menuEl.replaceChildren();
    if (menuEl.parentNode !== document.body) document.body.append(menuEl);
    if (menuAnchor && !menuAtMouse) menuAnchor.setAttribute('aria-expanded', 'false');
    menuAnchor = null;
    menuAtMouse = false;
  }

  /**
   * items: [{ label, action, danger }] or 'separator'.
   * With `point` (a right-click), the menu opens at the mouse instead of under `anchor`;
   * `anchor` is then only where keyboard focus goes back to.
   */
  function openMenu(anchor, items, point = null) {
    if (!point && menuAnchor === anchor) return closeMenu();
    closeMenu();
    menuAnchor = anchor;
    menuAtMouse = !!point;
    // An open sheet covers everything outside it, so a menu opened from a sheet has to live inside it.
    const sheet = anchor.closest('dialog');
    if (sheet) sheet.append(menuEl);
    if (!point) anchor.setAttribute('aria-expanded', 'true');
    for (const item of items) {
      if (item === 'separator') {
        menuEl.append(h('div', { class: 'menu-separator', role: 'separator' }));
        continue;
      }
      menuEl.append(h('button', {
        class: `menu-item${item.danger ? ' is-danger' : ''}`,
        type: 'button',
        role: 'menuitem',
        onclick: () => { const returnTo = menuAnchor; closeMenu(); if (returnTo && returnTo.isConnected) returnTo.focus(); item.action(); },
      }, item.label));
    }
    menuEl.hidden = false;
    const width = menuEl.offsetWidth;
    const height = menuEl.offsetHeight;
    let left;
    let top;
    if (point) {
      left = point.x;
      top = point.y;
    } else {
      const rect = anchor.getBoundingClientRect();
      left = rect.left + width > window.innerWidth - 8 ? rect.right - width : rect.left;
      top = rect.bottom + 6;
    }
    // Never let the menu hang off the edge of the window.
    menuEl.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
    menuEl.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    const first = $('.menu-item', menuEl);
    if (first) first.focus();
  }

  document.addEventListener('mousedown', (event) => {
    const onAnchor = !menuAtMouse && menuAnchor && menuAnchor.contains(event.target);
    if (menuEl.hidden || menuEl.contains(event.target) || onAnchor) return;
    closeMenu();
  });
  menuEl.addEventListener('keydown', (event) => {
    const items = [...menuEl.querySelectorAll('.menu-item')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      // Escape closes the menu only, not the sheet it may have been opened from.
      event.preventDefault();
      event.stopPropagation();
      const returnTo = menuAnchor;
      closeMenu();
      if (returnTo) returnTo.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Tab') {
      closeMenu();
    }
  });
  window.addEventListener('blur', closeMenu);

  // ---------------------------------------------------------------- sidebar

  const listEl = $('#project-list');
  let sidebarSignature = '';

  function visibleProjects() {
    const q = filter.trim().toLowerCase();
    if (!q) return state.projects;
    return state.projects.filter((p) => p.name.toLowerCase().includes(q) || (p.framework || '').toLowerCase().includes(q));
  }

  /**
   * The list in the order it is shown: pinned projects first (running or not),
   * then the other running ones, then the rest. When nothing is pinned or
   * running there is one plain list with no label.
   */
  function groupsOf(projects) {
    const pinned = projects.filter((p) => p.pinned);
    const running = projects.filter((p) => !p.pinned && isActive(p.runtime.status));
    const rest = projects.filter((p) => !p.pinned && !isActive(p.runtime.status));
    const groups = [];
    if (pinned.length) groups.push({ label: 'Pinned', projects: pinned });
    if (running.length) groups.push({ label: 'Running', projects: running });
    if (rest.length) groups.push({ label: !groups.length ? '' : running.length ? 'Not running' : 'Other projects', projects: rest });
    return groups;
  }

  const inListOrder = (projects) => groupsOf(projects).flatMap((group) => group.projects);

  function rowMenuItems(project) {
    const active = isActive(project.runtime.status);
    const items = [];
    if (active) {
      if (project.runtime.openUrl) items.push({ label: `Open ${hostOf(project.runtime.openUrl)}`, action: () => api.openUrl(project.runtime.openUrl) });
      items.push({ label: 'Stop', action: () => attempt(api.stop(project.id)) }, 'separator');
    } else if (!project.missing && project.services.some((s) => s.command)) {
      items.push({ label: 'Run', action: () => attempt(api.start(project.id)) }, 'separator');
    }
    return [...items, ...moreItems(project)];
  }

  function projectRow(project) {
    const active = isActive(project.runtime.status);
    const kind = kindOf(project);
    const action = active ? 'stop' : 'run';
    return h('div', {
      class: `row${project.id === selectedId ? ' is-selected' : ''}${active ? ' is-active' : ''}`,
      dataset: { id: project.id },
      oncontextmenu: (event) => {
        event.preventDefault();
        select(project.id); // redraws the list, so the row is looked up again below
        const row = listEl.querySelector(`.row[data-id="${CSS.escape(project.id)}"] .row-main`);
        if (row) openMenu(row, rowMenuItems(project), { x: event.clientX, y: event.clientY });
      },
    },
    h('button', {
      class: 'row-main',
      type: 'button',
      'aria-current': project.id === selectedId ? 'true' : null,
      onclick: () => select(project.id),
    },
    lamp(project.runtime.status),
    h('span', { class: 'row-text' },
      h('span', { class: 'row-title' },
        h('span', { class: 'row-name' }, project.name),
        project.pinned ? h('span', { class: 'row-pin', title: 'Pinned to the top' }, icon('pin', 12)) : null),
      h('span', { class: `row-kind${kind.warning ? ' is-warning' : ''}` },
        project.runtime.status === 'crashed' ? STATUS_TEXT.crashed : kind.text))),
    h('button', {
      class: 'row-toggle',
      type: 'button',
      title: active ? 'Stop' : 'Run',
      'aria-label': `${active ? 'Stop' : 'Run'} ${project.name}`,
      dataset: { action },
      onclick: () => { select(project.id); toggleRun(project); },
    }, icon(active ? 'stop' : 'play', 14)));
  }

  function renderSidebar() {
    const visible = visibleProjects();
    const signature = JSON.stringify([selectedId, filter, visible.map((p) => [p.id, p.name, p.runtime.status, kindOf(p).text, p.pinned])]);
    if (signature !== sidebarSignature) {
      sidebarSignature = signature;
      const focused = document.activeElement && listEl.contains(document.activeElement)
        ? { id: document.activeElement.closest('.row').dataset.id, toggle: document.activeElement.classList.contains('row-toggle') }
        : null;

      const nodes = [];
      for (const group of groupsOf(visible)) {
        if (group.label) nodes.push(h('div', { class: 'group-label' }, group.label));
        nodes.push(...group.projects.map(projectRow));
      }
      if (!visible.length && state.projects.length) {
        nodes.push(h('p', { class: 'empty-list' }, `No project matches “${filter.trim()}”.`));
      }
      listEl.replaceChildren(...nodes);

      if (focused) {
        const row = listEl.querySelector(`.row[data-id="${CSS.escape(focused.id)}"]`);
        const target = row && row.querySelector(focused.toggle ? '.row-toggle' : '.row-main');
        if (target) target.focus();
      }

      // A project that was just pinned or unpinned has moved: keep it in view.
      const moved = reveal && visible.find((p) => p.id === reveal.id);
      if (moved && moved.pinned === reveal.pinned) {
        const row = listEl.querySelector(`.row[data-id="${CSS.escape(reveal.id)}"]`);
        if (row) row.scrollIntoView({ block: 'nearest' });
        reveal = null;
      }
    }

    const busy = state.projects.filter((p) => isActive(p.runtime.status)).length;
    $('#sidebar-foot').hidden = busy === 0;
    $('#running-count').textContent = busy === 1 ? '1 running' : `${busy} running`;
  }

  function moveSelection(step) {
    const visible = visibleProjects();
    if (!visible.length) return;
    const ordered = inListOrder(visible); // the order of the list on screen
    const index = ordered.findIndex((p) => p.id === selectedId);
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, index + step))];
    if (next) select(next.id);
    const row = listEl.querySelector('.row.is-selected');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------------- output view

  const MAX_LINES = 5000;
  const LINK = /https?:\/\/[^\s"'<>]+/g;

  class LogView {
    constructor(el) {
      this.el = el;
      this.parser = new AnsiParser();
      el.addEventListener('click', (event) => {
        const link = event.target.closest('.log-link');
        if (link) api.openUrl(link.dataset.url);
      });
      this.clear();
    }

    clear() {
      this.parser.reset();
      this.line = null;
      this.overwrite = false;
      this.lines = 0;
      this.el.replaceChildren(h('div', { class: 'log-empty' }, 'Output shows up here when the project runs.'));
      this.empty = true;
    }

    _startLine() {
      if (this.empty) {
        this.el.replaceChildren();
        this.empty = false;
      }
      this.line = h('div', { class: 'log-line' });
      this.el.append(this.line);
      if (++this.lines > MAX_LINES) {
        this.el.firstChild.remove();
        this.lines--;
      }
    }

    _appendText(token) {
      const styled = (text) => {
        const span = document.createElement('span');
        if (token.cls) span.className = token.cls;
        if (token.color) span.style.color = token.color;
        span.textContent = text;
        return span;
      };
      let last = 0;
      for (const match of token.text.matchAll(LINK)) {
        const url = match[0].replace(/[.,;:!)\]]+$/, '');
        if (match.index > last) this.line.append(styled(token.text.slice(last, match.index)));
        const link = styled(url);
        link.classList.add('log-link');
        link.dataset.url = url;
        this.line.append(link);
        last = match.index + url.length;
      }
      if (last < token.text.length) this.line.append(styled(token.text.slice(last)));
    }

    write(text) {
      if (!text) return;
      const el = this.el;
      const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      for (const token of this.parser.feed(text)) {
        if (token.t === 'nl') {
          if (!this.line) this._startLine();
          this.line = null;
          this.overwrite = false;
        } else if (token.t === 'cr') {
          this.overwrite = true; // the next text replaces the current line (progress bars)
        } else {
          if (!this.line) this._startLine();
          if (this.overwrite) {
            this.line.replaceChildren();
            this.overwrite = false;
          }
          this._appendText(token);
        }
      }
      if (pinned) el.scrollTop = el.scrollHeight;
    }
  }

  // ---------------------------------------------------------------- detail panel

  const detailEl = $('#detail');
  let mounted = null; // what is currently built in the detail panel

  function structureOf(project) {
    return JSON.stringify([project.id, project.name, project.displayPath, project.services.map((s) => [s.id, s.name])]);
  }

  function activeService(project) {
    const id = activePart.get(project.id);
    return project.services.find((s) => s.id === id) || project.services[0];
  }

  function flushNotes() {
    if (mounted && mounted.notesTimer) {
      clearTimeout(mounted.notesTimer);
      mounted.notesTimer = null;
      api.setNotes(mounted.id, mounted.notes.value);
    }
  }

  function mountWelcome() {
    flushNotes();
    mounted = { id: null, welcome: true };
    detailEl.replaceChildren(h('section', { class: 'welcome' },
      h('h1', {}, 'Nothing to run yet'),
      h('p', {}, 'Point this at the folder where your projects live. It finds each one and works out how to start it, so you never have to remember the command again.'),
      h('div', { class: 'welcome-actions' },
        h('button', { class: 'button is-primary', type: 'button', onclick: () => startScan(state.documentsPath) }, `Scan ${folderName(state.documentsLabel)}`),
        h('button', { class: 'button', type: 'button', onclick: () => scanChosenFolder() }, 'Scan another folder…'),
        h('button', { class: 'button is-quiet', type: 'button', onclick: () => addProject() }, 'Add one project…'))));
  }

  function mountDetail(project) {
    flushNotes();
    const refs = {
      lamp: lamp(project.runtime.status, true),
      actions: h('div', { class: 'head-actions' }),
      kind: h('span', { class: 'kind' }),
      parts: h('div', { class: 'parts', role: 'tablist', 'aria-label': 'Parts of this project' }),
      recipe: h('ol', { class: 'recipe', 'aria-label': 'What Run does' }),
      callouts: h('div', {}),
      status: h('span', { class: 'screen-status' }),
      log: h('div', { class: 'log', tabIndex: 0, role: 'log', 'aria-label': 'Output' }),
      notes: h('textarea', {
        id: 'notes',
        rows: 2,
        spellcheck: true,
        placeholder: 'Anything you keep forgetting about this project: logins, test accounts, steps to do first.',
        value: project.notes || '',
      }),
    };

    refs.notes.addEventListener('input', () => {
      const live = state.projects.find((p) => p.id === mounted.id);
      if (live) live.notes = refs.notes.value;
      clearTimeout(mounted.notesTimer);
      mounted.notesTimer = setTimeout(flushNotes, 500);
    });
    refs.notes.addEventListener('blur', flushNotes);

    detailEl.replaceChildren(
      h('header', { class: 'head' },
        h('div', { class: 'head-main' },
          h('div', { class: 'title-row' }, refs.lamp, h('h1', { class: 'title' }, project.name)),
          h('div', { class: 'meta-row' },
            h('button', { class: 'path-button', type: 'button', title: words().showFolder, onclick: () => api.openFolder(project.id) }, project.displayPath),
            refs.kind)),
        refs.actions),
      refs.parts,
      refs.recipe,
      refs.callouts,
      h('section', { class: 'screen' },
        h('div', { class: 'screen-bar' },
          refs.status,
          h('button', { class: 'screen-button', type: 'button', onclick: copyOutput }, 'Copy output')),
        refs.log),
      h('section', { class: 'notes' },
        h('label', { for: 'notes' }, 'Notes'),
        refs.notes));

    mounted = {
      id: project.id,
      structure: structureOf(project),
      refs,
      notes: refs.notes,
      notesTimer: null,
      logView: new LogView(refs.log),
      logKey: '',
      logLoading: false,
    };
  }

  async function showLog(project, service) {
    const key = `${project.id}:${service.id}`;
    if (mounted.logKey === key) return;
    mounted.logKey = key;
    mounted.logLoading = true;
    mounted.logView.clear();
    const text = await attempt(api.getLog(project.id, service.id));
    // The selection may have moved on while this was loading.
    if (!mounted || mounted.logKey !== key) return;
    mounted.logView.clear();
    mounted.logView.write(text || '');
    mounted.logLoading = false;
    mounted.refs.log.scrollTop = mounted.refs.log.scrollHeight;
  }

  async function copyOutput() {
    const project = current();
    if (!project) return;
    const text = await attempt(api.getLog(project.id, activeService(project).id));
    if (!text) return toast('Nothing to copy yet');
    // Copy what you would read, without colour codes.
    const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_]/g, '');
    await attempt(api.copyText(plain));
    toast('Output copied');
  }

  function actionButtons(project) {
    const status = project.runtime.status;
    const buttons = [];
    if (project.runtime.openUrl && status !== 'stopping') {
      buttons.push(h('button', {
        class: 'button', type: 'button', title: project.runtime.openUrl,
        onclick: () => api.openUrl(project.runtime.openUrl),
      }, `Open ${hostOf(project.runtime.openUrl)}`));
    }
    if (status === 'running') {
      buttons.push(h('button', {
        class: 'button is-icon', type: 'button', title: 'Restart', 'aria-label': 'Restart',
        onclick: () => attempt(api.restart(project.id)),
      }, icon('restart')));
    }
    if (status === 'stopping') {
      buttons.push(h('button', { class: 'button is-stop', type: 'button', disabled: true, dataset: { main: '' } }, 'Stopping'));
    } else if (isActive(status)) {
      buttons.push(h('button', {
        class: 'button is-stop', type: 'button', dataset: { main: '' },
        onclick: () => attempt(api.stop(project.id)),
      }, icon('stop', 14), 'Stop'));
    } else {
      buttons.push(h('button', {
        class: 'button is-run', type: 'button', dataset: { main: '' },
        disabled: project.missing || !project.services.some((s) => s.command),
        onclick: () => attempt(api.start(project.id)),
      }, icon('play', 14), 'Run'));
    }
    buttons.push(h('button', {
      class: 'button is-icon', type: 'button', title: 'More', 'aria-label': 'More actions', 'aria-haspopup': 'menu',
      onclick: (event) => openMenu(event.currentTarget, moreItems(project)),
    }, icon('more')));
    return buttons;
  }

  function moreItems(project) {
    const hasSetup = project.services.some((s) => s.setup);
    const other = project.runtime.status === 'stopping' ? '' : project.runtime.otherUrl;
    const items = [
      ...(other ? [{ label: `Open ${hostOf(other)}`, action: () => api.openUrl(other) }, 'separator'] : []),
      { label: project.pinned ? 'Unpin' : 'Pin to top', action: () => togglePin(project) },
      { label: 'Edit how it runs…', action: () => openEditor(project) },
    ];
    if (hasSetup && !isActive(project.runtime.status)) {
      items.push({ label: 'Run setup again', action: () => attempt(api.runSetup(project.id)) });
    }
    if (!project.missing && project.services.some((s) => s.command)) items.push('separator', ...helpItems(project));
    items.push(
      'separator',
      { label: words().showFolder, action: () => api.openFolder(project.id) },
      { label: words().openTerminal, action: () => attempt(api.openTerminal(project.id)) },
      'separator',
      { label: 'Remove from list…', danger: true, action: () => attempt(api.removeProject(project.id)) },
    );
    return items;
  }

  function recipeSteps(project, service) {
    const steps = [];
    if (service.setup) {
      let note = 'only when you choose Run setup again';
      let done = false;
      if (service.setupCheck) {
        done = !service.needsSetup;
        note = done ? 'already done' : `runs first, because ${service.setupCheck} is not there yet`;
      }
      steps.push(h('li', { class: 'step' },
        h('span', { class: 'step-label' }, 'Set up'),
        h('code', { class: 'step-command' }, service.setup),
        h('span', { class: `step-note${done ? ' is-done' : ''}` }, note)));
    }
    steps.push(h('li', { class: 'step' },
      h('span', { class: 'step-label' }, 'Run'),
      service.command
        ? h('code', { class: 'step-command' }, service.command)
        : h('span', { class: 'step-command is-missing' }, 'no command yet'),
      service.cwd ? h('span', { class: 'step-note' }, `inside ${service.cwd}/`) : null));
    steps.push(h('li', { class: 'recipe-edit' },
      h('button', { class: 'link-button', type: 'button', onclick: () => openEditor(project) }, 'Edit')));
    return steps;
  }

  function callouts(project, service) {
    const out = [];
    if (project.missing) {
      out.push(h('div', { class: 'callout is-error' },
        h('span', { class: 'callout-text' }, `The folder ${project.displayPath} is gone. If you moved the project, point this at its new place.`),
        h('div', { class: 'callout-actions' },
          h('button', { class: 'button is-small', type: 'button', onclick: () => openEditor(project) }, 'Choose its folder…'))));
      return out;
    }
    const preferred = preferredAssistant();
    const askButton = () => h('button', {
      class: 'button is-small', type: 'button',
      onclick: () => openEditor(project, { ask: preferred ? preferred.id : 'menu' }),
    }, preferred ? `Ask ${preferred.label}` : 'Ask an AI…');
    if (!service.command) {
      out.push(h('div', { class: 'callout' },
        h('span', { class: 'callout-text' }, project.reason ? `${project.reason}.` : 'Could not work out how to start this one.'),
        h('div', { class: 'callout-actions' },
          askButton(),
          h('button', { class: 'button is-small', type: 'button', onclick: () => openEditor(project) }, 'Type the command…'))));
    } else if (project.uncertain) {
      out.push(h('div', { class: 'callout' },
        h('span', { class: 'callout-text' }, `This command is a best guess${project.reason ? ` (${project.reason})` : ''}. Check it before you rely on it.`),
        h('div', { class: 'callout-actions' },
          h('button', {
            class: 'button is-small', type: 'button',
            onclick: () => attempt(api.saveProject({ ...project, uncertain: false })),
          }, 'It is right'),
          askButton(),
          h('button', { class: 'button is-small', type: 'button', onclick: () => openEditor(project) }, 'Edit…'))));
    }
    const part = project.runtime.services[service.id];
    if (service.command && part && part.status === 'crashed') {
      out.push(h('div', { class: 'callout is-error' },
        h('span', { class: 'callout-text' }, 'This stopped with an error. An AI can read the output below and help you fix it.'),
        h('div', { class: 'callout-actions' },
          h('button', {
            class: 'button is-small', type: 'button', 'aria-haspopup': 'menu', dataset: { help: '' },
            onclick: (event) => openMenu(event.currentTarget, helpItems(project)),
          }, 'Get help'))));
    }
    return out;
  }

  function screenStatus(project, service) {
    const part = project.runtime.services[service.id] || { status: 'stopped', exitCode: null };
    let text = STATUS_TEXT[part.status];
    if (part.status === 'crashed') text = `Stopped unexpectedly with exit code ${part.exitCode}. The reason is usually in the last lines below.`;
    else if (part.status === 'stopped' && part.exitCode === 0) text = 'Finished';
    else if (part.status === 'running' && part.url) text = `Running at ${hostOf(part.url)}`;
    else if (part.status === 'running' && service.port) text = `Running. Waiting for port ${service.port} to answer.`;
    return { text, status: part.status };
  }

  function updateDetail(project) {
    const { refs } = mounted;
    const service = activeService(project);
    const hadFocus = refs.actions.contains(document.activeElement) && document.activeElement.dataset.main !== undefined;

    refs.lamp.dataset.status = project.runtime.status;
    refs.lamp.title = STATUS_TEXT[project.runtime.status];
    refs.kind.textContent = kindOf(project).text;

    if (!menuAnchor || !refs.actions.contains(menuAnchor)) {
      refs.actions.replaceChildren(...actionButtons(project));
      if (hadFocus) {
        const main = refs.actions.querySelector('[data-main]');
        if (main && !main.disabled) main.focus();
      }
    }

    if (project.services.length > 1) {
      refs.parts.hidden = false;
      refs.parts.replaceChildren(...project.services.map((s) => {
        const part = project.runtime.services[s.id] || { status: 'stopped' };
        return h('button', {
          class: 'part-tab', type: 'button', role: 'tab',
          'aria-selected': String(s.id === service.id),
          onclick: () => { activePart.set(project.id, s.id); render(); },
        }, lamp(part.status), s.name);
      }));
    } else {
      refs.parts.hidden = true;
    }

    refs.recipe.replaceChildren(...recipeSteps(project, service));
    // A menu opened from a callout keeps its button until it is closed.
    if (!menuAnchor || !refs.callouts.contains(menuAnchor)) refs.callouts.replaceChildren(...callouts(project, service));

    const status = screenStatus(project, service);
    refs.status.textContent = status.text;
    refs.status.dataset.status = status.status;

    showLog(project, service);
  }

  function renderDetail() {
    if (!state.loaded) return;
    if (!state.projects.length) {
      if (!mounted || !mounted.welcome) mountWelcome();
      return;
    }
    let project = current();
    if (!project) {
      project = inListOrder(state.projects)[0]; // the top of the list: a pinned project if there is one
      selectedId = project.id;
    }
    if (!mounted || mounted.id !== project.id || mounted.structure !== structureOf(project)) mountDetail(project);
    updateDetail(project);
  }

  function render() {
    renderDetail(); // first: it may pick the selection the sidebar then highlights
    renderSidebar();
  }

  // ---------------------------------------------------------------- editor sheet

  const editorEl = $('#editor');

  function envToText(env) {
    return Object.entries(env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
  }

  function textToEnv(text) {
    const env = {};
    for (const line of String(text).split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return env;
  }

  function blankPart(name = 'App') {
    return { id: '', name, command: '', cwd: '', setup: '', setupCheck: '', port: null, env: {} };
  }

  /**
   * Opens the editor for an existing project or a freshly detected recipe.
   * Nothing is stored until Save is pressed.
   */
  function openEditor(source, { isNew = false, ask = '' } = {}) {
    closeMenu();
    $('#toast').hidden = true; // a message from before would sit half hidden behind the sheet
    const draft = {
      id: source.id,
      name: source.name,
      path: source.path,
      displayPath: source.displayPath,
      type: source.type,
      framework: source.framework,
      url: source.url || '',
      localName: source.localName || '',
      useLocalName: typeof source.useLocalName === 'boolean' ? source.useLocalName : null,
      notes: source.notes || '',
      pinned: !!source.pinned,
      reason: source.reason || '',
      uncertain: !!source.uncertain,
      addedAt: source.addedAt,
      services: source.services.map((s) => ({ ...s, env: { ...(s.env || {}) } })),
    };
    let busy = '';      // '' | 'detect' | 'ai'
    let busyWho = '';   // the assistant that is reading the project right now
    let aiWho = '';     // who filled in the commands on screen, when it was an AI
    let aiNote = '';    // the AI's remark about the project, shown until saved
    let keepNote = true;
    let notice = '';
    let problem = '';

    const bind = (object, key, transform = (v) => v) => (event) => { object[key] = transform(event.target.value); };

    function field(label, input, hint) {
      return h('label', { class: 'field' },
        h('span', { class: 'field-label' }, label),
        input,
        hint ? h('span', { class: 'field-hint' }, hint) : null);
    }

    /** The project's own name in the browser: shop.localhost instead of localhost:5173. */
    function nameField() {
      const many = draft.services.length > 1;
      const isUsed = () => (draft.useLocalName === null ? !many || !!draft.localName.trim() : draft.useLocalName);
      return h('div', { class: 'field' },
        h('label', { class: 'field-label', for: 'local-name' }, 'Local name'),
        h('div', { class: 'field-inline local-name' },
          h('span', { class: 'field-suffix' },
            h('input', {
              type: 'text', class: 'mono', id: 'local-name', value: draft.localName, spellcheck: false,
              placeholder: source.currentName || 'made from the name above',
              oninput: (e) => { draft.localName = e.target.value; $('#use-local-name', editorEl).checked = isUsed(); },
            }),
            h('span', { class: 'mono' }, '.localhost')),
          h('label', {},
            h('input', { type: 'checkbox', id: 'use-local-name', checked: isUsed(), onchange: (e) => { draft.useLocalName = e.target.checked; } }),
            ' Use it for the Open button')),
        h('span', { class: 'field-hint' }, !state.localNames
          ? 'Local names are turned off in the app’s menu.'
          : many
            ? 'An address for the browser on this computer only. Parts that call each other often accept only localhost, so try it before you rely on it.'
            : 'An address for the browser on this computer only. If a login or saved data is missing there, untick this to go back to localhost.'));
    }

    function partCard(part, index) {
      const many = draft.services.length > 1;
      return h('div', { class: 'part-card' },
        many ? h('div', { class: 'part-card-head' },
          h('span', {}, part.name || `Part ${index + 1}`),
          h('button', {
            class: 'link-button', type: 'button',
            onclick: () => { draft.services.splice(index, 1); paint(); },
          }, 'Remove this part')) : null,
        many ? field('Name', h('input', { type: 'text', value: part.name, oninput: bind(part, 'name') })) : null,
        field('Run command',
          h('input', { type: 'text', class: 'mono', value: part.command, placeholder: 'npm run dev', spellcheck: false, oninput: bind(part, 'command') }),
          `Exactly what you would type in ${words().terminal} to start it.`),
        h('div', { class: 'field-row' },
          field('Setup command',
            h('input', { type: 'text', class: 'mono', value: part.setup, placeholder: 'npm install', spellcheck: false, oninput: bind(part, 'setup') }),
            'Installs what the project needs. Optional.'),
          field('Skip setup when this exists',
            h('input', { type: 'text', class: 'mono', value: part.setupCheck, placeholder: 'node_modules', spellcheck: false, oninput: bind(part, 'setupCheck') }),
            'A file or folder that setup creates.')),
        h('details', { open: !!(part.cwd || part.port || Object.keys(part.env || {}).length) },
          h('summary', {}, 'More options'),
          h('div', { class: 'field-row' },
            field('Folder inside the project',
              h('input', { type: 'text', class: 'mono', value: part.cwd, placeholder: 'frontend', spellcheck: false, oninput: bind(part, 'cwd') }),
              'Leave empty to run in the project folder.'),
            field('Port',
              h('input', { type: 'number', min: 1, max: 65535, value: part.port || '', placeholder: '3000', oninput: bind(part, 'port', (v) => Number(v) || null) }),
              'Used for the Open button when the project prints no address.')),
          field('Environment variables',
            h('textarea', { class: 'mono', rows: 2, value: envToText(part.env), placeholder: 'API_KEY=abc123', spellcheck: false, oninput: bind(part, 'env', textToEnv) }),
            'One NAME=value per line. Only this part sees them.')));
    }

    function paint() {
      const working = busy !== '';
      editorEl.replaceChildren(h('form', { class: 'sheet-form', method: 'dialog', onsubmit: save },
        h('div', { class: 'sheet-head' },
          h('h2', {}, isNew ? 'Add a project' : `How ${draft.name} runs`),
          isNew && draft.reason ? h('p', {}, `${draft.reason}. Change anything that looks wrong.`) : null),
        h('div', { class: 'sheet-body' },
          problem ? h('div', { class: 'callout is-error' }, h('span', { class: 'callout-text' }, problem)) : null,
          aiWho ? h('div', { class: 'callout is-plain', id: 'ai-result' },
            h('span', { class: 'callout-text' },
              `${aiWho} filled this in. Read the commands before you save: Run carries them out on this ${words().computer}.${aiNote ? ` ${aiWho} adds: ${aiNote}` : ''}`),
            aiNote ? h('label', {}, h('input', { type: 'checkbox', checked: keepNote, onchange: (e) => { keepNote = e.target.checked; } }), ' Keep that remark in the notes') : null) : null,
          notice ? h('div', { class: 'callout is-plain', id: 'ai-notice' }, h('span', { class: 'callout-text' }, notice)) : null,
          h('div', { class: 'field-row' },
            field('Name', h('input', { type: 'text', value: draft.name, required: true, oninput: bind(draft, 'name') })),
            field('Address to open',
              h('input', { type: 'text', class: 'mono', value: draft.url, placeholder: 'found automatically', spellcheck: false, oninput: bind(draft, 'url') }))),
          nameField(),
          h('div', { class: 'field' },
            h('span', { class: 'field-label' }, 'Folder'),
            h('div', { class: 'field-inline' },
              h('input', { type: 'text', class: 'mono', value: draft.displayPath || draft.path, readOnly: true, 'aria-label': 'Folder' }),
              h('button', { class: 'button is-small', type: 'button', disabled: working, onclick: chooseFolder }, 'Choose…'))),
          h('h3', { class: 'section-title' }, draft.services.length > 1 ? 'Parts that run together' : 'What Run does'),
          draft.services.length > 1
            ? h('p', { class: 'section-hint' }, 'Run starts all of these at once, each with its own output.')
            : null,
          draft.services.map(partCard),
          h('button', {
            class: 'button is-small', type: 'button',
            onclick: () => { draft.services.push(blankPart(`Part ${draft.services.length + 1}`)); paint(); },
          }, icon('plus', 14), 'Add a part that runs alongside')),
        h('div', { class: 'sheet-foot' },
          h('button', { class: 'button is-small', type: 'button', disabled: working, onclick: detectAgain },
            busy === 'detect' ? 'Looking…' : 'Detect again'),
          h('button', {
            class: 'button is-small', type: 'button', id: 'ask-ai', disabled: working, 'aria-haspopup': 'menu',
            onclick: (event) => openMenu(event.currentTarget, askItems()),
          }, busy === 'ai' ? [h('span', { class: 'spinner' }), `${busyWho} is reading the project…`] : 'Ask AI'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'button', type: 'button', onclick: () => editorEl.close() }, 'Cancel'),
          h('button', { class: 'button is-primary', type: 'submit', disabled: working }, isNew ? 'Add project' : 'Save'))));
    }

    function applyRecipe(recipe) {
      draft.type = recipe.type;
      draft.framework = recipe.framework;
      draft.reason = recipe.reason || '';
      draft.uncertain = !!recipe.uncertain;
      draft.services = recipe.services;
      if (recipe.url) draft.url = recipe.url;
    }

    async function detectAgain() {
      busy = 'detect';
      problem = '';
      paint();
      const recipe = await attempt(api.detectProject(draft.path));
      busy = '';
      if (recipe) {
        applyRecipe(recipe);
        aiWho = '';
        aiNote = '';
        notice = '';
      }
      paint();
    }

    /** Everything under the Ask AI button: the assistants on this computer, then copy and paste for any other AI. */
    function askItems() {
      const items = state.assistants.map((assistant) => ({
        label: `Ask ${assistant.label} to read the project`,
        action: () => askAssistant(assistant),
      }));
      if (items.length) items.push('separator');
      items.push(
        { label: 'Copy the question for any AI', action: copyQuestion },
        { label: 'Paste the AI’s answer', action: pasteAnswer },
      );
      return items;
    }

    /** Puts an AI's suggestion on screen for review. Nothing is saved or run here. */
    function showAnswer(result, who) {
      if (result && result.recipe) {
        applyRecipe(result.recipe);
        aiWho = who;
        aiNote = result.recipe.aiNotes || '';
        keepNote = true;
      } else if (result && result.error) {
        problem = result.error;
      }
    }

    async function askAssistant(assistant) {
      localStorage.setItem('assistant', assistant.id);
      busy = 'ai';
      busyWho = assistant.label;
      problem = '';
      notice = '';
      paint();
      const result = await attempt(api.figureOut(draft.path, assistant.id));
      busy = '';
      if (!editorEl.open) return;
      showAnswer(result, assistant.label);
      paint();
    }

    async function copyQuestion() {
      problem = '';
      const copied = await attempt(api.copyQuestion(draft.path));
      if (copied) {
        notice = 'The question is copied. It holds this project’s file names, its README and its settings files, with anything that looks like a password hidden. Paste it into any AI, copy the whole reply, then come back and choose Ask AI, Paste the AI’s answer.';
      }
      paint();
    }

    async function pasteAnswer() {
      problem = '';
      notice = '';
      showAnswer(await attempt(api.pasteAnswer(draft.path)), 'The AI');
      paint();
    }

    async function chooseFolder() {
      const picked = await attempt(api.pickFolder('Choose the project folder'));
      if (!picked) return;
      draft.path = picked.path;
      draft.displayPath = picked.displayPath;
      if (isNew) {
        const recipe = await attempt(api.detectProject(picked.path));
        if (recipe) { applyRecipe(recipe); draft.name = recipe.name; }
      }
      paint();
    }

    async function save(event) {
      event.preventDefault();
      if (busy) return;
      draft.name = draft.name.trim();
      if (!draft.name) return;
      const url = draft.url.trim();
      if (url && !/^https?:\/\//i.test(url)) {
        problem = 'The address to open must start with http:// or https://';
        return paint();
      }
      if (aiNote && keepNote && !draft.notes.includes(aiNote)) {
        draft.notes = draft.notes ? `${draft.notes}\n\n${aiNote}` : aiNote;
      }
      // Saving means the command has been looked at, so it is no longer a guess.
      let saved;
      try {
        saved = await api.saveProject({ ...draft, url, uncertain: false });
      } catch (err) {
        problem = plainError(err); // a toast would sit half hidden behind the sheet
        return paint();
      }
      editorEl.close();
      if (mounted && mounted.id === saved.id) mounted.structure = ''; // rebuild, notes may have changed
      selectedId = saved.id;
      localStorage.setItem('selected', saved.id);
      applyState({ ...state, projects: upsertLocal(saved) });
    }

    paint();
    if (!editorEl.open) editorEl.showModal();
    const firstField = isNew ? $('input[type="text"]', editorEl) : $('.part-card input.mono', editorEl);
    if (firstField) firstField.focus();
    const asked = state.assistants.find((a) => a.id === ask);
    if (asked) askAssistant(asked);
    else if (ask) openMenu($('#ask-ai', editorEl), askItems());
  }

  function upsertLocal(project) {
    const others = state.projects.filter((p) => p.id !== project.id);
    return [...others, project].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  async function addProject() {
    const picked = await attempt(api.pickFolder('Choose the project folder'));
    if (!picked) return;
    const recipe = await attempt(api.detectProject(picked.path));
    if (!recipe) return;
    if (recipe.alreadyAdded) {
      const existing = state.projects.find((p) => p.path === picked.path);
      if (existing) select(existing.id);
      return toast(`${recipe.name} is already in your list`);
    }
    openEditor(recipe, { isNew: true });
  }

  // ---------------------------------------------------------------- scan sheet

  const scannerEl = $('#scanner');

  async function scanChosenFolder() {
    const picked = await attempt(api.pickFolder('Choose the folder that holds your projects'));
    if (picked) startScan(picked.path, picked.displayPath);
  }

  async function startScan(root, fullLabel = state.documentsLabel) {
    closeMenu();
    const label = folderName(fullLabel);
    let results = null;
    const chosen = new Set();

    function paint() {
      if (!results) {
        scannerEl.replaceChildren(h('div', { class: 'sheet-form' },
          h('div', { class: 'sheet-head' }, h('h2', {}, `Looking through ${label}`)),
          h('div', { class: 'sheet-body' },
            h('div', { class: 'scan-status' }, h('span', { class: 'spinner' }), 'Finding projects and working out how each one starts…')),
          h('div', { class: 'sheet-foot' },
            h('span', { class: 'spacer' }),
            h('button', { class: 'button', type: 'button', onclick: () => scannerEl.close() }, 'Cancel'))));
        return;
      }
      const fresh = results.filter((r) => !r.alreadyAdded);
      const count = chosen.size;
      scannerEl.replaceChildren(h('form', { class: 'sheet-form', method: 'dialog', onsubmit: importChosen },
        h('div', { class: 'sheet-head' },
          h('h2', {}, results.length ? `Found ${results.length} ${results.length === 1 ? 'project' : 'projects'} in ${label}` : `No projects found in ${label}`),
          h('p', {}, results.length
            ? 'Untick anything you do not want in the list. You can change how each one runs later.'
            : 'Nothing in this folder looks like a project. Try the folder that holds your code, or add one project by hand.')),
        h('div', { class: 'sheet-body' },
          results.length ? h('ul', { class: 'scan-list' }, results.map((r, index) => {
            const commands = r.services.map((s) => s.command).filter(Boolean);
            const id = `scan-${index}`;
            return h('li', { class: `scan-item${r.alreadyAdded ? ' is-disabled' : ''}` },
              h('input', {
                type: 'checkbox', id, checked: chosen.has(r.path), disabled: r.alreadyAdded,
                onchange: (e) => { if (e.target.checked) chosen.add(r.path); else chosen.delete(r.path); paintFoot(); },
              }),
              h('label', { class: 'scan-name', for: id }, r.name),
              h('span', { class: 'scan-kind' }, r.alreadyAdded ? 'Already in your list' : (r.services.length > 1 ? `${r.services.length} parts` : r.framework)),
              commands.length
                ? h('span', { class: 'scan-command' }, commands.join('   +   '))
                : h('span', { class: 'scan-command is-missing' }, 'Could not work out the run command. Add it anyway and fix it later.'),
              h('span', { class: 'scan-path' }, r.displayPath));
          })) : null),
        h('div', { class: 'sheet-foot' },
          fresh.length ? h('button', {
            class: 'link-button', type: 'button',
            onclick: () => {
              const all = fresh.every((r) => chosen.has(r.path));
              chosen.clear();
              if (!all) fresh.forEach((r) => chosen.add(r.path));
              paint();
            },
          }, fresh.every((r) => chosen.has(r.path)) ? 'Untick all' : 'Tick all') : null,
          h('span', { class: 'spacer' }),
          h('button', { class: 'button', type: 'button', onclick: () => scannerEl.close() }, results.length ? 'Cancel' : 'Close'),
          results.length ? h('button', { class: 'button is-primary', type: 'submit', id: 'scan-add', disabled: count === 0 },
            count === 1 ? 'Add 1 project' : `Add ${count} projects`) : null)));
    }

    function paintFoot() {
      const button = $('#scan-add', scannerEl);
      if (!button) return;
      button.disabled = chosen.size === 0;
      button.textContent = chosen.size === 1 ? 'Add 1 project' : `Add ${chosen.size} projects`;
    }

    async function importChosen(event) {
      event.preventDefault();
      const picked = results.filter((r) => chosen.has(r.path));
      const added = await attempt(api.importProjects(picked));
      if (!added) return;
      scannerEl.close();
      toast(added.length === 1 ? 'Added 1 project' : `Added ${added.length} projects`);
      const fresh = await attempt(api.getState());
      if (fresh) {
        if (added.length && !current()) selectedId = added[0];
        applyState(fresh);
      }
    }

    paint();
    if (!scannerEl.open) scannerEl.showModal();
    const found = await attempt(api.scan(root));
    if (!scannerEl.open) return; // cancelled while scanning
    if (!found) return scannerEl.close();
    results = found;
    // Tick everything new that has a run command; the unsure ones are left for you to decide.
    for (const r of results) {
      if (!r.alreadyAdded && r.services.some((s) => s.command)) chosen.add(r.path);
    }
    paint();
  }

  // ---------------------------------------------------------------- wiring

  function applyState(next) {
    Object.assign(state, next, { loaded: true });
    // The stylesheet leaves room for the Mac's window buttons only on a Mac.
    if (state.system.id) document.body.dataset.platform = state.system.id;
    render();
  }

  $('#add-button').append(icon('plus'));
  $('#add-button').addEventListener('click', (event) => openMenu(event.currentTarget, [
    { label: `Scan ${folderName(state.documentsLabel)} for projects`, action: () => startScan(state.documentsPath) },
    { label: 'Scan another folder…', action: scanChosenFolder },
    'separator',
    { label: 'Add one project…', action: addProject },
  ]));

  $('#stop-all').addEventListener('click', () => attempt(api.stopAll()));

  const searchEl = $('#search');
  searchEl.addEventListener('input', () => { filter = searchEl.value; renderSidebar(); });
  searchEl.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); moveSelection(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); moveSelection(-1); }
    else if (event.key === 'Enter') {
      const visible = visibleProjects();
      if (visible.length && !visible.some((p) => p.id === selectedId)) select(visible[0].id);
    } else if (event.key === 'Escape' && searchEl.value) {
      searchEl.value = '';
      filter = '';
      renderSidebar();
    }
  });
  listEl.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    moveSelection(event.key === 'ArrowDown' ? 1 : -1);
    const row = listEl.querySelector('.row.is-selected .row-main');
    if (row) row.focus();
  });

  api.on('state', applyState);

  api.on('log', (projectId, serviceId, text) => {
    if (mounted && !mounted.logLoading && mounted.logKey === `${projectId}:${serviceId}`) mounted.logView.write(text);
  });

  api.on('log:reset', (projectId, serviceId) => {
    if (mounted && mounted.logKey === `${projectId}:${serviceId}`) mounted.logView.clear();
  });

  // Commands from the menu bar at the top of the screen and from the menu bar icon.
  api.on('menu', (action, argument) => {
    const project = current();
    const modalOpen = editorEl.open || scannerEl.open;
    if (action === 'select') { if (!modalOpen && argument) select(argument); return; }
    if (modalOpen) return;
    if (action === 'scan') return scanChosenFolder();
    if (action === 'add') return addProject();
    if (action === 'find') { searchEl.focus(); searchEl.select(); return; }
    if (!project) return;
    if (action === 'run' && !isActive(project.runtime.status)) attempt(api.start(project.id));
    else if (action === 'stop' && isActive(project.runtime.status)) attempt(api.stop(project.id));
    else if (action === 'restart') attempt(api.restart(project.id));
    else if (action === 'open' && project.runtime.openUrl) api.openUrl(project.runtime.openUrl);
    else if (action === 'finder') api.openFolder(project.id);
    else if (action === 'edit') openEditor(project);
    else if (action === 'pin') togglePin(project);
  });

  window.addEventListener('beforeunload', flushNotes);

  api.getState().then(applyState);
})();
