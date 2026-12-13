'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { adjustScript, adjusterFor, isPagePart, askInFull, PageAdjuster } = require('../src/main/pagechecks');

/** What the code answers on a page with this address. */
function answer(code, address) {
  const url = new URL(address);
  const location = { href: url.href, origin: url.origin, protocol: url.protocol, host: url.host, hostname: url.hostname, port: url.port, pathname: url.pathname };
  const context = { location, document: { location }, URL };
  context.window = context; context.self = context;
  return JSON.stringify(vm.runInNewContext(code, context));
}
const AT_LOCALHOST = 'http://localhost:3000/admin';
const BY_NAME = ['http://shop.localhost/admin', 'http://shop.localhost:4080/admin'];

test('Page checks: by name, a page gets the same answer as at localhost', () => {
  const checks = [
    "location.hostname === 'localhost'",
    'window.location.hostname=="localhost"',
    'document.location.hostname !== `localhost`',
    '"localhost"===window.location.hostname',
    '"localhost"!==self.location.hostname?1:2',
    "window?.location?.hostname === 'localhost'",
    "location.host === 'localhost:3000'",
    "'localhost:3000' === location.host",
    "location.origin === 'http://localhost:3000'",
    "location.host === 'localhost:5173'",
    "location.origin === 'http://localhost'",
    "location.port === '3000'",
    'window.location.port == 3000',
    '"3000"===location.port',
    "location.port === '5173'",
    "['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)",
    "['localhost','127.0.0.1','[::1]'].indexOf(location.hostname) !== -1",
    "['localhost:3000', 'localhost:5173'].includes(location.host)",
    "new Set(['localhost', '127.0.0.1']).has(location.hostname)",
    'const LOCAL = new Set(["localhost", "127.0.0.1"]); const host = location.hostname; LOCAL.has(host)',
    'const l=["localhost","127.0.0.1"],e=location.hostname;l.includes(e)',
    'const HOSTS = /^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/; HOSTS.test(location.hostname)',
    '/^localhost$/.test(location.hostname)',
    '/^localhost:\\d+$/.test(location.host)',
    '/^https?:\\/\\/localhost(:\\d+)?\\//.test(location.href)',
    'location.hostname.match(/^localhost$/) !== null',
    "location.host.startsWith('localhost')",
    "location.href.startsWith('http://localhost:')",
    "const host = window.location.hostname; host === 'localhost' || host === '127.0.0.1'",
    "const { hostname } = window.location; hostname === 'localhost'",
    "const { hostname: h, pathname } = location; h === 'localhost' && pathname === '/admin'",
    "let where = ''; switch (window.location.hostname) { case 'localhost': where = 'dev'; break; default: where = 'live'; } where",
    "location.hostname === 'localhost' ? 'http://localhost:8000' : 'https://api.example.com'",
    "const isLocal = () => ['localhost'].includes(new URL(location.href).hostname); isLocal()",
    "['127.0.0.1'].includes(location.hostname)",
    "location.hostname === 'shop.example'",
  ];
  for (const check of checks) {
    const expected = answer(check, AT_LOCALHOST);
    for (const name of BY_NAME) {
      assert.equal(answer(adjustScript(check, 3000), name), expected, `${name}: ${check}`);
      // The way webpack serves code in development: as text inside eval("...").
      const inText = `eval(${JSON.stringify(check)})`;
      assert.equal(answer(adjustScript(inText, 3000), name), expected, `inside eval, ${name}: ${check}`);
    }
    assert.equal(answer(adjustScript(check, 3000), AT_LOCALHOST), expected, `no change at localhost: ${check}`);
    // The port says nothing about the address, and the router serves nothing but local names.
    if (!check.includes('.port')) {
      assert.equal(answer(adjustScript(check, 3000), 'https://shop.example/'), answer(check, 'https://shop.example/'), `nor for any other address: ${check}`);
    }
  }
});

test('Page checks: code that builds an address, or already knows local names, is left alone', () => {
  for (const code of [
    'new WebSocket(`${location.protocol}//${location.hostname}:${location.port}/ws`)',
    "const url = location.protocol + '//' + location.hostname + (location.port ? ':' + location.port : '') + '/api';",
    'const socketHost = `${null || importMetaUrl.hostname}:${hmrPort || importMetaUrl.port}${"/"}`;',
    '`${window.location.origin}/auth/callback`',
    "document.cookie = 'a=1; domain=' + location.hostname;",
    "location.hostname = 'example.com'",
    "location.hostname.endsWith('.localhost')",
    '/\\.localhost$/.test(location.hostname)',
    "['shop.localhost'].includes(location.hostname.toLowerCase())",
    'if (sent.host === location.host) ownPage = true;',
    'event.origin !== location.origin',
    "x.port === '3000'; const port = 3000;",
    "const a = 'localhost';",
  ]) assert.equal(adjustScript(code, 3000), code);
});

test('Page checks: values that are not addresses behave as before', () => {
  const values = '[undefined, null, 5, {}, ["localhost"], "", "localhost", "notlocalhost", "x.localhost.evil.example", "evil.example"]';
  for (const check of ["(v) => v === 'localhost'", "(v) => ['localhost'].includes(v)", "(v) => 'localhost' !== v"]) {
    const code = `${values}.map(${check})`;
    assert.notEqual(adjustScript(code, 3000), code);
    assert.equal(answer(adjustScript(code, 3000), AT_LOCALHOST), answer(code, AT_LOCALHOST), check);
  }
});

// ---------------------------------------------------------------- pages

/** Sends the pieces through and returns what came out after each, then the rest. */
async function through(pieces, port = 3000) {
  const stream = new PageAdjuster(port);
  const out = [];
  let now = '';
  stream.on('data', (d) => { now += d.toString('latin1'); });
  for (const piece of pieces) {
    await new Promise((resolve) => stream.write(Buffer.from(piece, 'latin1'), resolve));
    out.push(now);
    now = '';
  }
  await new Promise((resolve) => { stream.on('end', resolve); stream.end(); });
  return [...out, now];
}

test('Page checks: in a page only scripts are changed, however it is cut into pieces', async () => {
  const check = "if (location.hostname === 'localhost') go()";
  const page = `<!doctype html><p>${check} caf\xc3\xa9</p><script data-x="a>b">${check}</script>`
    + `<script type="application/json">{"a":"${check}"}</script><script type=module>${check}</script>`
    + `<script>self.__next_f.push([1,"${check}"])</script><script src="/a.js"></script><b>end</b>`;
  const changed = adjustScript(check, 3000);
  const expected = page.replace(`"a>b">${check}`, () => `"a>b">${changed}`).replace(`module>${check}`, () => `module>${changed}`);
  assert.notEqual(expected, page);
  assert.equal((await through([page])).join(''), expected);
  assert.equal((await through([...page])).join(''), expected, 'one letter at a time');
});

test('Page checks: a page that comes in pieces is not held back', async () => {
  const out = await through(['<h1>Loading</h1>', '<p>a < b</p><scr', 'ipt>one()', '</script><p>done</p>', '<script>never closed']);
  assert.deepEqual(out, ['<h1>Loading</h1>', '<p>a < b</p>', '', '<script>one()</script><p>done</p>', '', '<script>never closed']);
});

test('Page checks: only pages and scripts the browser is going to run are touched', () => {
  const kind = (headers, statusCode = 200) => { const a = adjusterFor({ headers, statusCode }, 3000); return a && a.constructor.name; };
  assert.equal(kind({ 'content-type': 'text/html; charset=utf-8' }), 'PageAdjuster');
  for (const type of ['text/javascript', 'application/javascript; charset=UTF-8', 'application/x-javascript']) assert.equal(kind({ 'content-type': type }), 'ScriptAdjuster');
  for (const type of ['application/json', 'text/plain', 'text/css', 'image/png', 'text/event-stream', undefined]) assert.equal(kind({ 'content-type': type }), null);
  assert.equal(kind({ 'content-type': 'text/html', 'content-encoding': 'br' }), null);
  assert.equal(kind({ 'content-type': 'text/javascript' }, 206), null);
  assert.equal(kind({ 'content-type': 'text/html', 'content-security-policy': "script-src 'sha256-abc='" }), null, 'a changed script would no longer match its fingerprint');

  const req = (method, dest) => ({ method, headers: dest ? { 'sec-fetch-dest': dest } : {} });
  for (const dest of ['document', 'script', 'iframe', 'worker', undefined]) assert.equal(isPagePart(req('GET', dest)), true, dest);
  for (const r of [req('GET', 'empty'), req('GET', 'image'), req('POST', 'document'), req('HEAD')]) assert.equal(isPagePart(r), false);
  assert.deepEqual(askInFull(['Host', 'a', 'If-None-Match', '"x"', 'accept-encoding', 'gzip', 'Cookie', 'b=1']), ['Host', 'a', 'Cookie', 'b=1', 'Accept-Encoding', 'identity']);
});
