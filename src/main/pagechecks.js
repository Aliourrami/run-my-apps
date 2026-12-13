'use strict';
// Pages that ask "am I on localhost?" and refuse, or behave like the public site, when not.
//
//   if (location.hostname === 'localhost') ...
//   ['localhost', '127.0.0.1'].includes(window.location.hostname)
//
// Opened by a local name, such a page sees "shop.localhost" and gets the wrong answer. The
// browser does not let anyone change what `location` says, but every page and script passes
// through the router. On the way, the checks (and only the checks) are given the address the
// page would have at localhost. The project's own files are never touched.
//
// Code that builds an address from `location` is left alone on purpose: with "localhost" in
// it, that address would lead away from the name, and live refresh and logins would break.

const { Transform } = require('stream');

const MAX_SCRIPT = 64 * 1024 * 1024; // larger files are passed on as they are

// A quote as it appears in a script, or in a script inside a string (webpack's "eval" mode): ' or \"
const QUOTE = '\\\\*["\'`]';
// 'localhost', "localhost:3000" or `http://localhost:3000`
const LITERAL = `(${QUOTE})((?:https?://)?localhost(?::(\\d+))?)\\1`;
const CHAIN = '[\\w$]+(?:\\s*\\??\\.\\s*[\\w$]+)*'; // window.location.hostname
const CHAIN_END = '(?![\\w$]|\\s*\\??\\.|\\s*[(\\[])';
const EQUALS = '\\s*[!=]==?\\s*';
// The inside of a list. "[::1]" is a common member, so those brackets are allowed.
const LIST = '\\[(?:[^\\[\\]]|\\[::1?\\]){0,400}\\]';
// A pattern. In code inside a string its backslashes are doubled.
const REGEX = '/(?![*/])(?:[^/\\n\\\\]|\\\\{1,2}.){1,300}/[a-z]*';

// Starting only at the beginning of a word keeps this quick in files with very long words, such as data.
const COMPARED = new RegExp(`((?<![\\w$])[\\w$]+|[)\\]])(?=${EQUALS}${LITERAL.replace('\\1', '\\2')})`, 'g');
const COMPARED_REVERSED = new RegExp(`${LITERAL}(${EQUALS})(?!(?:typeof|await|void|new|delete|yield|function|async|class)\\b)(${CHAIN})${CHAIN_END}`, 'g');
const LOOKED_UP = new RegExp(`(\\??\\.\\s*(?:includes|indexOf|has|test)\\s*\\(\\s*)((?:new\\s+URL\\s*\\([^()]{0,200}\\)\\s*\\.\\s*)?${CHAIN})(?=\\s*[,)])`, 'g');
const STARTS_WITH = new RegExp(`(?<![\\w$])(hostname|host|origin|href)(?=\\s*\\??\\.\\s*startsWith\\s*\\(\\s*${QUOTE}(?:https?://)?localhost)`, 'g');
const MATCHED = new RegExp(`(?<![\\w$])(hostname|host|origin|href)(?=\\s*\\??\\.\\s*(?:match|search)\\s*\\(\\s*(${REGEX}))`, 'g');
const SWITCHED = /(\bswitch\s*\(\s*(?:[\w$]+\s*\??\.\s*)*)(hostname)(?=\s*\))/g;
const PORT = new RegExp(`(\\blocation\\s*\\??\\.\\s*port)(?=${EQUALS}(?:${QUOTE})?\\d)`, 'g');
const PORT_REVERSED = new RegExp(`((?:${QUOTE})\\d+(?:${QUOTE})${EQUALS}(?:[\\w$]+\\s*\\??\\.\\s*)*location\\s*\\??\\.\\s*port)${CHAIN_END}`, 'g');
const NAMED_LISTS = new RegExp(`(?<![\\w$])([\\w$]+)\\s*=\\s*(?:new\\s+Set\\s*\\(\\s*)?(${LIST}|${REGEX})`, 'g');
const LIST_BEFORE = new RegExp(`(${LIST})\\s*\\)?\\s*$`);
const REGEX_BEFORE = new RegExp(`(${REGEX})$`);

/** True for a list or a pattern that means this computer and does not know local names yet. */
const meansLocalhost = (source) => /\blocalhost\b/.test(source) && !/\.localhost\b/.test(source);

/**
 * Adjusts the checks in one script.
 * @param {string} code
 * @param {number} port the project's own port, which is what the page would see at localhost
 */
function adjustScript(code, port) {
  if (!/localhost|hostname|\bport\b/.test(code)) return code;
  const own = port === 80 ? 'localhost' : `localhost:${port}`;
  // Added behind the value being checked: shop.localhost -> localhost. Any other value stays as
  // it is. Written without quotes and backslashes, so it also fits in code inside a string.
  const as = (address) => `?.replace?.(/[^/]+[.]localhost(:[0-9]+)?(?![^/])/,/${address}/.source)`;
  /**
   * The address to put in place of the name: with the port where the value has one at
   * localhost. `location.host` does. A variable called "host" may hold either, so there
   * it depends on what it is checked against.
   */
  const addressFor = (chain, against = '') => {
    const name = chain.match(/[\w$]*$/)[0];
    if (name === 'hostname') return 'localhost';
    if (name === 'origin' || name === 'href' || (name === 'host' && chain !== name)) return own;
    return /localhost:/.test(against) && !/localhost(?!:)/.test(against) ? own : 'localhost';
  };

  if (code.includes('localhost')) {
    // value === 'localhost'. A literal with the port of some other project is left alone.
    const fits = (literal, literalPort) => (literalPort ? Number(literalPort) === port : !literal.includes('//') || port === 80);
    code = code.replace(COMPARED, (value, _v, _q, literal, literalPort, offset, whole) => (
      fits(literal, literalPort) ? value + as(addressFor((whole[offset - 1] === '.' ? '.' : '') + value, literal)) : value));
    code = code.replace(COMPARED_REVERSED, (all, _q, literal, literalPort, _eq, chain) => (
      fits(literal, literalPort) ? all + as(addressFor(chain, literal)) : all));
    code = code.replace(STARTS_WITH, (name, _n, offset, whole) => name + as(addressFor((whole[offset - 1] === '.' ? '.' : '') + name)));
    code = code.replace(MATCHED, (name, _n, pattern, offset, whole) => (
      meansLocalhost(pattern) ? name + as(addressFor((whole[offset - 1] === '.' ? '.' : '') + name, pattern)) : name));
  }

  // ['localhost', ...].includes(value), LOCAL_HOSTS.has(value), /^localhost$/.test(value)
  let lists = null;
  const listNamed = (name) => {
    if (!lists) {
      lists = new Map();
      if (code.includes('localhost')) for (const m of code.matchAll(NAMED_LISTS)) if (meansLocalhost(m[2])) lists.set(m[1], m[2]);
    }
    return lists.get(name);
  };
  code = code.replace(LOOKED_UP, (all, _call, chain, offset, whole) => {
    const before = whole.slice(Math.max(0, offset - 420), offset);
    const inPlace = before.includes('localhost') && (before.match(LIST_BEFORE) || before.match(REGEX_BEFORE));
    if (inPlace) return meansLocalhost(inPlace[1]) ? all + as(addressFor(chain, inPlace[1])) : all;
    const list = listNamed(before.match(/[\w$]*$/)[0]);
    return list || /(?:^|\W)hostname$/.test(chain) ? all + as(addressFor(chain, list)) : all;
  });

  code = code.replace(SWITCHED, (all) => all + as('localhost'));

  // location.port === '3000': by name there is no port in the address, or the router's.
  if (port === 80) return code;
  const asPort = `?.replace?.(/^[0-9]{0,5}$/,/${port}/.source)`;
  return code.replace(PORT, (all) => all + asPort).replace(PORT_REVERSED, (all) => all + asPort);
}

/** A whole script file: it is needed complete, because a check may be cut in two anywhere. */
class ScriptAdjuster extends Transform {
  constructor(port) {
    super();
    this.projectPort = port;
    this.chunks = [];
    this.size = 0;
  }

  _transform(chunk, _encoding, callback) {
    if (!this.chunks) return callback(null, chunk);
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size <= MAX_SCRIPT) return callback();
    const all = Buffer.concat(this.chunks);
    this.chunks = null;
    return callback(null, all);
  }

  _flush(callback) {
    if (!this.chunks) return callback();
    // latin1 keeps every byte as it is, whatever the file's real encoding.
    const code = Buffer.concat(this.chunks).toString('latin1');
    return callback(null, Buffer.from(adjustScript(code, this.projectPort), 'latin1'));
  }
}

/**
 * A page: only what is inside <script> is looked at. The rest goes on at once, because
 * many frameworks send a page in pieces and the browser shows each as it comes.
 */
class PageAdjuster extends Transform {
  constructor(port) {
    super();
    this.projectPort = port;
    this.held = '';
    this.off = false;
  }

  _transform(chunk, _encoding, callback) {
    if (this.off) return callback(null, chunk);
    this.held += chunk.toString('latin1');
    return callback(null, Buffer.from(this._ready(), 'latin1'));
  }

  _flush(callback) {
    callback(null, Buffer.from(this.held, 'latin1'));
  }

  /** Takes everything that is complete out of `held`. */
  _ready() {
    let out = '';
    while (true) {
      const open = this.held.match(/<script\b/i);
      const outside = open ? this.held.slice(0, open.index) : this.held;
      if (/<meta[^>]+'sha(?:256|384|512)-/i.test(outside)) this.off = true; // see adjusterFor
      if (this.off || this.held.length > MAX_SCRIPT) return this._take(out, this.held.length);
      if (!open) {
        // The end may be the beginning of "<script".
        const partial = this.held.match(/<(?:s(?:c(?:r(?:i(?:p(?:t)?)?)?)?)?)?$/i);
        return this._take(out, partial ? partial.index : this.held.length);
      }
      const script = this.held.slice(open.index).match(/^(<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>)([\s\S]*?)<\/script/i);
      if (!script) return this._take(out, open.index);
      const [all, tag, code] = script;
      out = this._take(out, open.index) + tag + (this._isCode(tag, code) ? adjustScript(code, this.projectPort) : code) + all.slice(tag.length + code.length);
      this.held = this.held.slice(all.length);
    }
  }

  _take(out, length) {
    const taken = this.held.slice(0, length);
    this.held = this.held.slice(length);
    return out + taken;
  }

  _isCode(tag, code) {
    const type = (tag.match(/\stype\s*=\s*["']?([^\s"'>]+)/i) || [])[1];
    if (type && !/^(?:module|text\/babel|(?:text|application)\/(?:x-)?(?:java|ecma)script)/i.test(type)) return false;
    // Data of Next.js, in which the length of each text is written down.
    return !code.includes('__next_f');
  }
}

/**
 * The stream to send an answer through, or null when it is to be passed on as it is.
 * @param {import('http').IncomingMessage} answer
 * @param {number} port
 */
function adjusterFor(answer, port) {
  const { headers, statusCode } = answer;
  if (statusCode === 204 || statusCode === 206 || statusCode === 304) return null;
  if (headers['content-encoding'] && headers['content-encoding'] !== 'identity') return null;
  const type = String(headers['content-type'] || '');
  if (/^\s*(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i.test(type)) return new ScriptAdjuster(port);
  // A page that lists fingerprints of its scripts would have a changed one refused by the browser.
  if (/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type) && !/'sha(?:256|384|512)-/.test(String(headers['content-security-policy'] || ''))) {
    return new PageAdjuster(port);
  }
  return null;
}

const PAGE_PARTS = new Set(['document', 'iframe', 'frame', 'script', 'worker', 'sharedworker', 'serviceworker']);

/** True when the browser is going to run what it asks for. Data fetched by a page is never changed. */
function isPagePart(req) {
  const use = req.headers['sec-fetch-dest']; // not sent by every browser
  return req.method === 'GET' && (!use || PAGE_PARTS.has(use));
}

// The answer must come in full and uncompressed: "not changed since last time" would leave the
// browser with a copy from before the checks were adjusted.
const NOT_FOR_PAGE_PARTS = new Set(['accept-encoding', 'if-none-match', 'if-modified-since']);

/** The request headers for a page or script. */
function askInFull(rawHeaders) {
  const kept = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (!NOT_FOR_PAGE_PARTS.has(rawHeaders[i].toLowerCase())) kept.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return [...kept, 'Accept-Encoding', 'identity'];
}

module.exports = { adjustScript, adjusterFor, isPagePart, askInFull, PageAdjuster };
