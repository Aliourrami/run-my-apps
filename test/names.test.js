'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { NameRouter, assignNames, cleanLocalName, slug, localTarget, opensWithName, askedAsLocalhost, wantsPort, labelOf } = require('../src/main/names');
const { adjustScript } = require('../src/main/pagechecks');
const { Store } = require('../src/main/store');

const part = (over = {}) => ({ command: 'npm run dev', cwd: '', port: null, ...over });

// ---------------------------------------------------------------- names

test('Names: a project title becomes a name a browser accepts', () => {
  assert.equal(slug('My Shop'), 'my-shop');
  assert.equal(slug('mockup-generator (1)'), 'mockup-generator-1');
  assert.equal(slug('packer v2.0'), 'packer-v2-0');
  assert.equal(slug('Café Événements'), 'cafe-evenements');
  assert.equal(slug('--odd__name--'), 'odd-name');
  assert.equal(slug('متجر'), '');
  assert.match(slug('a b'.repeat(200)), /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/);
});

test('Names: a typed name may be a whole address', () => {
  assert.equal(cleanLocalName(' Shop '), 'shop');
  assert.equal(cleanLocalName('http://shop.localhost:4080/admin?x=1'), 'shop');
  assert.equal(cleanLocalName('shop.local'), 'shop');
  assert.equal(cleanLocalName('myshop.com'), 'myshop-com');
  assert.equal(cleanLocalName('<script>'), 'script');
  assert.equal(cleanLocalName(undefined), '');
});

test('Names: every project gets its own, and a typed name wins over an automatic one', () => {
  const names = assignNames([
    { id: 'a', name: 'Shop' }, { id: 'b', name: 'shop!' }, { id: 'c', name: 'Other', localName: 'shop' },
    { id: 'd', name: '日本' }, { id: 'e', name: '…' },
  ]);
  assert.deepEqual(Object.fromEntries(names), { c: 'shop', a: 'shop-2', b: 'shop-3', d: 'project', e: 'project-2' });
});

test('Names: only plain http addresses on this computer can have one', () => {
  assert.deepEqual(localTarget('http://localhost:5173/app/?a=1#x'), { port: 5173, path: '/app/?a=1#x' });
  assert.deepEqual(localTarget('http://127.0.0.1'), { port: 80, path: '/' });
  assert.deepEqual(localTarget('http://[::1]:3000/'), { port: 3000, path: '/' });
  for (const other of ['https://localhost:3000', 'http://example.com', 'http://localhost.example.com', 'file:///etc/passwd', '', undefined]) {
    assert.equal(localTarget(other), null, String(other));
  }
});

test('Names: projects with several parts keep localhost until told otherwise', () => {
  assert.equal(opensWithName({ services: [part()] }), true);
  assert.equal(opensWithName({ services: [part(), part()] }), false);
  assert.equal(opensWithName({ services: [part(), part()], useLocalName: true }), true);
  assert.equal(opensWithName({ services: [part()], useLocalName: false }), false);
  assert.equal(opensWithName({ services: [part(), part()], localName: 'shop' }), true, 'typing a name means wanting it');
  assert.equal(opensWithName({ services: [part(), part()], localName: 'shop', useLocalName: false }), false);
});

test('Names: a project that needs port 80 itself is recognised', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-names-'));
  const project = (service, url = '') => ({ path: dir, url, services: [part(service)] });
  assert.equal(wantsPort(project({ port: 80 }), 80), true);
  assert.equal(wantsPort(project({}, 'http://localhost/admin'), 80), true);
  assert.equal(wantsPort(project({ command: 'docker run -p 80:8080 x' }), 80), true);
  assert.equal(wantsPort(project({ command: 'docker run -p 8080:80 x' }), 80), false);
  assert.equal(wantsPort(project({ port: 3000 }), 80), false);

  const compose = project({ command: 'docker compose up' });
  assert.equal(wantsPort(compose, 80), false, 'no compose file');
  const write = (ports) => fs.writeFileSync(path.join(dir, 'compose.yml'), `services:\n  web:\n    ports:\n${ports}`);
  write('      - "8080:80"\n');
  assert.equal(wantsPort(compose, 80), false);
  write('      - "80:8080"\n');
  assert.equal(wantsPort(compose, 80), true);
  write('      - 127.0.0.1:80:8080\n');
  assert.equal(wantsPort(compose, 80), true);
  write('      - target: 8080\n        published: 80\n');
  assert.equal(wantsPort(compose, 80), true);
});

test('Names: the typed name and the choice are saved, cleaned', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rma-names-'));
  const file = path.join(dir, 'projects.json');
  const store = new Store(file);
  const plain = store.upsert({ name: 'A', path: dir, services: [{}] });
  assert.equal(plain.localName, '');
  assert.equal(plain.useLocalName, null);
  const named = store.upsert({ name: 'B', path: dir, services: [{}], localName: 'My Shop.localhost', useLocalName: false });
  const again = new Store(file).get(named.id);
  assert.equal(again.localName, 'my-shop');
  assert.equal(again.useLocalName, false);
});

test('Names: the name is read from the Host header', () => {
  assert.equal(labelOf('Shop.localhost:4080'), 'shop');
  assert.equal(labelOf('shop.localhost.'), 'shop');
  for (const other of ['localhost', '127.0.0.1:80', 'example.com', 'localhost.example.com', '.localhost', undefined]) {
    assert.equal(labelOf(other), null, String(other));
  }
});

// ---------------------------------------------------------------- router

const listen = (server, host = '127.0.0.1') => new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));

/** A port nothing uses right now. */
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Asks the router for a page of `host`, the way a browser would. */
function ask(port, host, { method = 'GET', path: where = '/', headers = {}, body = null, address = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: address, port, method, path: where, headers: { Host: host, ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: res.rawHeaders, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function setUp(t, handler, { host = '127.0.0.1', status = 'running', asLocalhost = false } = {}) {
  const project = http.createServer(handler);
  const target = await listen(project, host);
  const shop = { name: 'Shop <1>', status, port: target, asLocalhost };
  const router = new NameRouter({ find: (label) => (label === 'shop' ? shop : null), ports: [await freePort()] });
  const port = await router.start();
  assert.ok(port, 'the router found a port');
  t.after(async () => { await router.stop(); project.closeAllConnections(); project.close(); });
  return { router, port, project, shop, target };
}

test('Router: a request for the name reaches the project unchanged, and so does the answer', async (t) => {
  const { port } = await setUp(t, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('Set-Cookie', ['a=1', 'b=2']);
      res.setHeader('X-Host', req.headers.host);
      res.statusCode = 201;
      res.end(`${req.method} ${req.url} ${Buffer.concat(chunks)}`);
    });
  });
  const answer = await ask(port, `shop.localhost:${port}`, { method: 'POST', path: '/a%20b?q=1', body: 'hello' });
  assert.equal(answer.status, 201);
  assert.equal(answer.body, 'POST /a%20b?q=1 hello');
  assert.deepEqual(answer.headers['set-cookie'], ['a=1', 'b=2']);
  assert.equal(answer.headers['x-host'], `shop.localhost:${port}`, 'the project sees the name, so its own links use it');
  assert.equal(answer.raw.filter((h) => /^date$/i.test(h)).length, 1, 'no header is added twice');
});

test('Router: a project that answers only to its localhost address works by name, and can still tell strangers', async (t) => {
  // The checks a careful project makes: the exact address, and no writing from another site.
  const { port, target, project } = await setUp(t, (req, res) => {
    const own = `localhost:${target}`;
    if (req.headers.host !== own) { res.statusCode = 403; return res.end('wrong host'); }
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${own}`) { res.statusCode = 403; return res.end('cross-site'); }
    const to = { '/in': `http://${own}/welcome?a=1`, '/ip': `http://127.0.0.1:${target}/x`, '/out': 'https://accounts.example/login', '/rel': '/next' }[req.url];
    if (to) { res.statusCode = 302; res.setHeader('Location', to); }
    res.setHeader('Set-Cookie', ['s=1; Path=/; Secure; HttpOnly', 't=2; Domain=localhost; SameSite=Lax']);
    res.end(String(req.headers.referer));
  }, { asLocalhost: true });
  const site = `http://shop.localhost:${port}`;
  const go = (where, options) => ask(port, `shop.localhost:${port}`, { path: where, ...options });

  const page = await go('/', { headers: { Referer: `${site}/cart?x=1` } });
  assert.equal(page.status, 200);
  assert.equal(page.body, `http://localhost:${target}/cart?x=1`);
  assert.deepEqual(page.headers['set-cookie'], ['s=1; Path=/; Secure; HttpOnly', 't=2; SameSite=Lax']);

  assert.equal((await go('/', { method: 'POST', body: 'x', headers: { Origin: site } })).status, 200, 'its own page may write');
  for (const origin of ['http://evil.example', 'http://other.localhost', `${site}.evil.example`, 'null']) {
    const refused = await go('/', { method: 'POST', body: 'x', headers: { Origin: origin } });
    assert.equal(refused.body, 'cross-site', origin);
  }

  assert.equal((await go('/in')).headers.location, `${site}/welcome?a=1`, 'redirects stay on the name');
  assert.equal((await go('/ip')).headers.location, `${site}/x`);
  assert.equal((await go('/out')).headers.location, 'https://accounts.example/login');
  assert.equal((await go('/rel')).headers.location, '/next');

  const upgraded = new Promise((resolve) => project.once('upgrade', (req, socket) => { resolve(req.headers); socket.destroy(); }));
  const req = http.request({ host: '127.0.0.1', port, headers: { Host: `shop.localhost:${port}`, Origin: site, Connection: 'Upgrade', Upgrade: 'websocket' } });
  req.on('error', () => {});
  req.end();
  const ws = await upgraded;
  assert.equal(ws.host, `localhost:${target}`, 'the same for a WebSocket');
  assert.equal(ws.origin, `http://localhost:${target}`);
  assert.equal(ws.upgrade, 'websocket');
});

test('Router: pages and scripts that accept only localhost accept the name, and data is passed on untouched', async (t) => {
  const check = "location.hostname === 'localhost'";
  let seen;
  const { port, target } = await setUp(t, (req, res) => {
    seen = req.headers;
    const type = { '/app.js': 'text/javascript', '/': 'text/html', '/data': 'application/json' }[req.url];
    const body = req.url === '/' ? `<script>${check}</script>` : check;
    if (req.headers['if-none-match'] === '"1"') { res.statusCode = 304; return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, ETag: '"1"' });
    res.end(body);
  }, { asLocalhost: true });
  const go = (where, headers = {}) => ask(port, 'shop.localhost', { path: where, headers: { 'If-None-Match': '"1"', 'Accept-Encoding': 'gzip', ...headers } });
  const changed = adjustScript(check, target);

  const script = await go('/app.js', { 'Sec-Fetch-Dest': 'script' });
  assert.equal(script.status, 200, 'the browser is not told to use a copy from before');
  assert.equal(script.body, changed);
  assert.equal(script.headers['content-length'], undefined, 'the old length no longer fits');
  assert.equal(seen['accept-encoding'], 'identity');
  assert.equal((await go('/')).body, `<script>${changed}</script>`);

  assert.equal((await go('/app.js', { 'Sec-Fetch-Dest': 'empty' })).status, 304, 'what a page fetches as data is passed on as it is');
  const data = await go('/data', { 'If-None-Match': '' });
  assert.equal(data.body, check);
  assert.equal(data.headers['content-length'], String(check.length));
});

test('Router: PHP projects see the name itself, because they build their links from it', () => {
  assert.equal(askedAsLocalhost({ type: 'php' }), false);
  for (const type of ['node', 'python', 'ruby', 'notebook', 'multi', 'unknown', undefined]) assert.equal(askedAsLocalhost({ type }), true, String(type));
});

test('Router: a project that listens on ::1 only is reached too', async (t) => {
  const probe = net.createServer();
  const hasV6 = await new Promise((resolve) => { probe.once('error', () => resolve(false)); probe.listen(0, '::1', () => probe.close(() => resolve(true))); });
  if (!hasV6) return t.skip('no IPv6 here');
  const { port } = await setUp(t, (_req, res) => res.end('six'), { host: '::1' });
  assert.equal((await ask(port, 'shop.localhost')).body, 'six');
  assert.equal((await ask(port, 'shop.localhost', { address: '::1' })).body, 'six', 'and the router answers on both addresses');
});

test('Router: a live stream arrives piece by piece', async (t) => {
  let say;
  const { port } = await setUp(t, (_req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.flushHeaders(); say = (s) => res.write(s); });
  const res = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, headers: { Host: 'shop.localhost' }, agent: false }, resolve).on('error', reject));
  assert.equal(res.headers['content-type'], 'text/event-stream', 'headers arrive before any data');
  say('data: 1\n\n');
  const first = await new Promise((resolve) => res.once('data', resolve));
  assert.equal(String(first), 'data: 1\n\n');
  res.destroy();
});

test('Router: WebSockets are passed through in both directions', async (t) => {
  const { port, project, router } = await setUp(t, (_req, res) => res.end());
  project.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // Says hello to whoever connects, then repeats what it is sent.
    const frame = (text) => Buffer.concat([Buffer.from([0x81, text.length]), Buffer.from(text)]);
    socket.write(frame(`hello ${req.url}`));
    socket.on('data', (d) => {
      const mask = d.subarray(2, 6);
      socket.write(frame(String(d.subarray(6).map((byte, i) => byte ^ mask[i % 4]))));
    });
    socket.on('error', () => {});
  });
  const req = http.request({ host: '127.0.0.1', port, path: '/hmr', headers: { Host: 'shop.localhost', Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' } });
  req.end();
  const [socket, head] = await new Promise((resolve, reject) => { req.on('upgrade', (_res, s, h) => resolve([s, h])); req.on('error', reject); });
  const next = () => new Promise((resolve) => socket.once('data', resolve));
  const hello = head.length ? head : await next();
  assert.equal(String(hello.subarray(2)), 'hello /hmr');
  socket.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0x68, 0x69])); // "hi", masked with zeros
  assert.equal(String((await next()).subarray(2)), 'hi');

  const closed = new Promise((resolve) => socket.once('close', resolve));
  socket.on('error', () => {});
  await router.stop();
  await closed; // stopping the router does not wait for open WebSockets
});

test('Router: anything that is not one of its names is refused, so other sites cannot use it', async (t) => {
  let reached = 0;
  const { port } = await setUp(t, (_req, res) => { reached++; res.end('secret'); });
  for (const host of ['evil.example', `127.0.0.1:${port}`, 'localhost', 'other.localhost', 'shop.localhost.evil.example']) {
    const answer = await ask(port, host);
    assert.equal(answer.status, 404, host);
    assert.ok(!answer.body.includes('secret'));
  }
  assert.equal(reached, 0);
});

test('Router: connections from other computers are dropped before anything is read', () => {
  const router = new NameRouter({ find: () => assert.fail('nothing may be looked up') });
  const dropped = (remoteAddress) => {
    const socket = new net.Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
    router._server().emit('connection', socket);
    const { destroyed } = socket;
    socket.destroy();
    return destroyed;
  };
  for (const address of ['192.168.1.20', '::ffff:192.168.1.20', 'fe80::1', '10.0.0.127', undefined]) assert.equal(dropped(address), true, String(address));
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(dropped(address), false, address);
});

test('Router: a project that is stopped, starting or not answering gets a plain page that tries again', async (t) => {
  const { port, shop, router } = await setUp(t, (_req, res) => res.end('up'));
  const target = shop.port;

  Object.assign(shop, { status: 'stopped', port: null });
  let page = await ask(port, 'shop.localhost');
  assert.equal(page.status, 503);
  assert.match(page.body, /http-equiv="refresh"/);
  assert.ok(page.body.includes('Shop &#60;1&#62; is not running'), 'the name is shown as text, never as HTML');

  shop.status = 'running';
  assert.match((await ask(port, 'shop.localhost')).body, /is starting/);

  shop.port = await freePort();
  page = await ask(port, 'shop.localhost', { method: 'POST', body: 'x'.repeat(100000) });
  assert.equal(page.status, 502);

  shop.port = router.port; // an address that points back at the router must not go round in circles
  assert.equal((await ask(port, 'shop.localhost')).status, 503);

  shop.port = target;
  assert.equal((await ask(port, 'shop.localhost')).body, 'up');
});

test('Router: takes the next port when one is busy or to be avoided, and frees it when stopped', async (t) => {
  const busy = net.createServer();
  const busyPort = await listen(busy);
  t.after(() => busy.close());
  const [second, third] = [await freePort(), await freePort()];
  const router = new NameRouter({ find: () => null, ports: [busyPort, second, third] });
  assert.equal(await router.start(), second);
  assert.equal(await router.start(), second, 'starting twice changes nothing');
  await router.stop();
  assert.equal(router.port, null);
  assert.equal(await router.start((port) => port === second), third);
  await router.stop();

  // Both ports are free again for anyone else.
  for (const port of [second, third]) {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(await new NameRouter({ find: () => null, ports: [busyPort] }).start(), null, 'no port at all is not an error');
});
