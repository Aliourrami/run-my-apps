'use strict';
// Local names: http://my-shop.localhost instead of http://localhost:5173.
//
// Browsers send every name ending in .localhost to this computer by themselves, so
// nothing has to be changed in the system and no password is needed. What is missing
// is something that knows which project a name belongs to. That is the small router
// below: it listens on port 80 (the one browsers use when an address has no port),
// reads the name in each request, and passes the request on to the project's own port.

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream');
const { portInUse } = require('./runner');
const { adjusterFor, isPagePart, askInFull } = require('./pagechecks');

const SUFFIX = '.localhost';
// 80 gives addresses without a number. The others are for when 80 is taken or not allowed.
const PORTS = [80, 4080, 14080];
const MAX_LABEL = 50;
const HEADER_LIMIT = 64 * 1024; // local sites share few limits with real ones; cookies can be large
// Headers about one connection only; each side of the router has its own.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'upgrade']);
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];

// ---------------------------------------------------------------- names

/** "Café & Shop 2.0" -> "cafe-shop-2-0". Empty when nothing usable is left. */
function slug(value) {
  return String(value || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, MAX_LABEL).replace(/-$/, '');
}

/** A name typed by the user. Pasting the whole address ("http://shop.localhost/") works too. */
function cleanLocalName(value) {
  return slug(String(value || '').trim()
    .replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.local(?:host)?\.?$/i, ''));
}

/**
 * Gives every project a name of its own: the one typed for it, or one made from its
 * title. Typed names are handed out first; a name that is taken gets a number.
 * @param {object[]} projects in the order they were added, so that names stay the same
 * @returns {Map<string, string>} project id -> name, without ".localhost"
 */
function assignNames(projects) {
  const taken = new Set();
  const names = new Map();
  const give = (project, wanted) => {
    let label = wanted;
    for (let n = 2; taken.has(label); n++) label = `${wanted}-${n}`;
    taken.add(label);
    names.set(project.id, label);
  };
  for (const p of projects) if (p.localName) give(p, p.localName);
  for (const p of projects) if (!p.localName) give(p, slug(p.name) || 'project');
  return names;
}

/** Where a local address points: { port, path }, or null when it is not plain http on this computer. */
function localTarget(address) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== 'http:') return null;
  if (!['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]'].includes(url.hostname)) return null;
  return { port: Number(url.port) || 80, path: url.pathname + url.search + url.hash };
}

/**
 * Whether Open uses the name when the user has not said. Parts that call each other
 * often accept only the localhost address they were written for, so those keep it until
 * the user chooses otherwise, or types a name for the project.
 */
function opensWithName(project) {
  if (typeof project.useLocalName === 'boolean') return project.useLocalName;
  return project.services.length === 1 || !!project.localName;
}

/**
 * Whether a project is told it was asked for as "localhost:4321", the way it would be
 * without the router. Many projects answer to no other name, as a protection, and some
 * do so for one page only. PHP is the exception: Laravel and others write the address
 * they were asked for into every link and form, so they must see the name itself.
 */
function askedAsLocalhost(project) {
  return project.type !== 'php';
}

/** True when a project is going to listen on `port` itself, so the router must leave it free. */
function wantsPort(project, port) {
  const own = localTarget(project.url);
  if (own && own.port === port) return true;
  // "80:8080", 127.0.0.1:80:80 or published: 80, in a docker command or a compose file.
  const published = new RegExp(`(?:^|[\\s"':=])${port}:\\d+|published:\\s*["']?${port}\\b`, 'm');
  return project.services.some((service) => {
    if (service.port === port) return true;
    if (!/\bdocker\b|\bpodman\b/.test(service.command || '')) return false;
    if (published.test(service.command)) return true;
    const dir = path.resolve(project.path, service.cwd || '');
    return COMPOSE_FILES.some((name) => {
      try { return published.test(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return false; }
    });
  });
}

// ---------------------------------------------------------------- pages of our own

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The plain page shown when there is no project to pass the request on to. */
function sendPage(res, status, title, message, { retry = false } = {}) {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8">${retry ? '<meta http-equiv="refresh" content="2">' : ''}
<meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:22vh auto 0;padding:0 1.5rem}h1{font-size:1.4rem;margin:0 0 .5rem}p{margin:0;opacity:.75}</style>
</head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

// ---------------------------------------------------------------- the router

const isLoopback = (address) => /^(?:::ffff:)?127\.|^::1$/.test(address || '');

/** "Shop.localhost:4080" -> "shop"; null for anything that is not one of our names. */
function labelOf(hostHeader) {
  const host = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (!host.endsWith(SUFFIX)) return null;
  return host.slice(0, -SUFFIX.length) || null;
}

/**
 * Connects to this computer and nowhere else, without asking DNS. Some servers listen
 * on 127.0.0.1 only and some on ::1 only, so both are offered.
 */
function loopbackLookup(_host, options, callback) {
  const both = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
  if (options.all) callback(null, both);
  else callback(null, both[0].address, both[0].family);
}
const toProject = (port) => ({ host: 'localhost', port, lookup: loopbackLookup, autoSelectFamily: true });

function withoutHopByHop(rawHeaders) {
  const kept = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (!HOP_BY_HOP.has(rawHeaders[i].toLowerCase())) kept.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return kept;
}

/**
 * The headers of a request as the project would get them without the router.
 * Only the project's own address is changed. Another site in Origin or Referer stays as
 * it is, so that a project can still tell a request of its own from one of a stranger.
 * @param {string[]} rawHeaders name, value, name, value...
 * @param {string} site the address in the browser, such as "http://shop.localhost"
 */
function askAsLocalhost(rawHeaders, site, port) {
  const own = `http://localhost:${port}`;
  return rawHeaders.map((value, i) => {
    if (i % 2 === 0) return value;
    const name = rawHeaders[i - 1].toLowerCase();
    if (name === 'host') return `localhost:${port}`;
    if (name === 'origin' && value.toLowerCase() === site) return own;
    if (name === 'referer' && value.toLowerCase().startsWith(`${site}/`)) return own + value.slice(site.length);
    return value;
  });
}

/** The other way round: redirects and cookies in the answer are made to fit the name. */
function answerAsName(rawHeaders, site, port) {
  return rawHeaders.map((value, i) => {
    if (i % 2 === 0) return value;
    const name = rawHeaders[i - 1].toLowerCase();
    if (name === 'location') {
      const target = localTarget(value);
      return target && target.port === port ? site + target.path : value;
    }
    if (name === 'set-cookie') return value.replace(/;\s*domain=\.?localhost(?=\s*(?:;|$))/gi, '');
    return value;
  });
}

class NameRouter {
  /**
   * @param {object} options
   * @param {(label: string) => ({ name: string, status: string, port: number|null, asLocalhost: boolean } | null)} options.find
   * @param {number[]} [options.ports] tried in order
   */
  constructor({ find, ports = PORTS }) {
    this.find = find;
    this.ports = ports;
    /** The port it is listening on, or null. */
    this.port = null;
    this.servers = [];
    this.queue = Promise.resolve();
  }

  /** Starts listening on the first port that is free and not in `avoid`. Resolves with it, or null. */
  start(avoid = () => false) {
    return this._next(async () => {
      if (this.port) return this.port;
      for (const port of this.ports) {
        if (avoid(port) || await portInUse(port)) continue;
        const servers = await this._listen(port);
        if (!servers) continue;
        this.servers = servers;
        this.port = port;
        break;
      }
      return this.port;
    });
  }

  /** Stops listening and frees the port. */
  stop() {
    return this._next(async () => {
      const servers = this.servers;
      this.servers = [];
      this.port = null;
      await Promise.all(servers.map(closeServer));
    });
  }

  /** Starts and stops follow each other, never overlap. */
  _next(job) {
    const result = this.queue.then(job);
    this.queue = result.catch(() => {});
    return result;
  }

  async _listen(port) {
    const servers = [];
    try {
      servers.push(await this._listenOn(port, '127.0.0.1'));
      try {
        servers.push(await this._listenOn(port, '::1'));
      } catch (err) {
        // A computer with IPv6 turned off works with the first address alone.
        if (err.code !== 'EADDRNOTAVAIL' && err.code !== 'EAFNOSUPPORT') throw err;
      }
      return servers;
    } catch (err) {
      await Promise.all(servers.map(closeServer));
      // macOS lets an ordinary app have port 80 only when it listens on every address.
      // Connections from other computers are then dropped in _server() below.
      if (err.code !== 'EACCES' || process.platform !== 'darwin') return null;
    }
    for (const address of ['::', '0.0.0.0']) {
      try { return [await this._listenOn(port, address)]; } catch { /* the next one, or the next port */ }
    }
    return null;
  }

  _listenOn(port, address) {
    return new Promise((resolve, reject) => {
      const server = this._server();
      server.once('error', reject);
      server.listen({ port, host: address }, () => {
        server.off('error', reject);
        server.on('error', () => { /* one failed connection must not take the app down */ });
        resolve(server);
      });
    });
  }

  _server() {
    // No time limit on a request: uploads and long answers are the project's business.
    const server = http.createServer({ maxHeaderSize: HEADER_LIMIT, requestTimeout: 0 }, (req, res) => this._request(req, res));
    server.sockets = new Set();
    server.on('connection', (socket) => {
      if (!isLoopback(socket.remoteAddress)) return socket.destroy();
      server.sockets.add(socket);
      socket.once('close', () => server.sockets.delete(socket));
    });
    server.on('upgrade', (req, socket, head) => this._upgrade(req, socket, head));
    server.on('clientError', (_err, socket) => socket.destroy());
    return server;
  }

  /**
   * The project a request is for, with the port to send it to (null while there is none).
   * `site` is set when the project is to be asked as localhost (see askedAsLocalhost).
   */
  _projectFor(req) {
    const label = labelOf(req.headers.host);
    const project = label && this.find(label);
    if (!project) return null;
    // A project whose address is the router itself would send requests round in circles.
    return {
      ...project,
      port: project.port === this.port ? null : project.port,
      site: project.asLocalhost ? `http://${req.headers.host.toLowerCase()}` : '',
    };
  }

  _request(req, res) {
    res.on('error', () => { /* the browser went away */ });
    const project = this._projectFor(req);
    if (!project) {
      return sendPage(res, 404, 'No project has this name',
        'Run My Apps knows no project with this address. The name may have been changed.');
    }
    if (!project.port) {
      const busy = project.status === 'running' || project.status === 'setup';
      return sendPage(res, 503, busy ? `${project.name} is starting` : `${project.name} is not running`,
        busy ? 'This page opens by itself when it is ready.'
          : 'Press Run in Run My Apps, and this page opens by itself when it is ready.', { retry: true });
    }

    const failed = () => {
      if (res.headersSent) return res.destroy();
      req.resume();
      sendPage(res, 502, `${project.name} does not answer`,
        'It may still be starting. This page tries again by itself. If nothing changes, look at its output in Run My Apps.', { retry: true });
    };
    const pagePart = isPagePart(req);
    const asked = withoutHopByHop(project.site ? askAsLocalhost(req.rawHeaders, project.site, project.port) : req.rawHeaders);
    let upstream;
    try {
      upstream = http.request({
        ...toProject(project.port),
        agent: false,
        method: req.method,
        path: req.url,
        headers: pagePart ? askInFull(asked) : asked,
        setHost: false,
        maxHeaderSize: HEADER_LIMIT,
      });
    } catch {
      return failed();
    }
    upstream.on('error', failed);
    upstream.on('response', (answer) => {
      // Pages and scripts that accept only localhost learn to accept the name (see pagechecks.js).
      const adjuster = pagePart ? adjusterFor(answer, project.port) : null;
      try {
        res.sendDate = false;
        let headers = withoutHopByHop(answer.rawHeaders);
        if (adjuster) headers = headers.filter((_, i) => !/^content-length$/i.test(headers[i - (i % 2)]));
        res.writeHead(answer.statusCode, answer.statusMessage, project.site ? answerAsName(headers, project.site, project.port) : headers);
      } catch {
        answer.destroy();
        return failed();
      }
      // Sent right away: a live stream may have nothing to say for a while.
      res.flushHeaders();
      pipeline(...[answer, adjuster, res].filter(Boolean), () => { /* either side may hang up */ });
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  /** WebSockets, which development servers use to refresh the page: the two ends are simply joined. */
  _upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    const project = this._projectFor(req);
    if (!project || !project.port) return socket.destroy();
    const upstream = net.connect(toProject(project.port));
    upstream.setNoDelay(true);
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      let request = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      const headers = project.site ? askAsLocalhost(req.rawHeaders, project.site, project.port) : req.rawHeaders;
      for (let i = 0; i < headers.length; i += 2) request += `${headers[i]}: ${headers[i + 1]}\r\n`;
      upstream.write(`${request}\r\n`, 'latin1');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  }
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // Includes WebSockets, which the server no longer counts as its own.
    for (const socket of server.sockets) socket.destroy();
  });
}

module.exports = { NameRouter, assignNames, cleanLocalName, slug, localTarget, opensWithName, askedAsLocalhost, wantsPort, labelOf, SUFFIX };
