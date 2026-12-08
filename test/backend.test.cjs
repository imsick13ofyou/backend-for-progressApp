const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { test, after } = require('node:test');
const { createApp } = require('../dist/app');
const { loadConfig } = require('../dist/config');
const { createDatabase, initializeDatabase } = require('../dist/db');
const { hashToken } = require('../dist/auth');

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to a dedicated PostgreSQL test database');
const admin = createDatabase(process.env.TEST_DATABASE_URL);
after(() => admin.end());
const token = 'a'.repeat(43);
const authorization = `Bearer ${token}`;
const password = 'Learning-password-123';
const frontendOrigin = 'https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app';

async function database(t) {
  const schema = `test_progress_${randomBytes(8).toString('hex')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const db = createDatabase(url.toString());
  t.after(async () => {
    if (!db.ended) await db.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  });
  await initializeDatabase(db);
  return { db, databaseUrl: url.toString() };
}

async function serve(t, options = {}) {
  const storage = options.storage || await database(t);
  const { db } = storage;
  await db.query('INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', ['alice', 'alice@example.com', 'fixture-only', 0]);
  await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [hashToken(token), 'alice', Date.now() + 3600000]);
  const config = { ...loadConfig({}), corsOrigins: ['https://app.example.com'], ...options.config };
  const server = createApp(config, db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { ...storage, url: `http://127.0.0.1:${server.address().port}` };
}

async function post(url, route, body, bearer) {
  return fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
}

test('production requires PostgreSQL; invalid ports, URLs, session lifetimes and CORS fail early', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /DATABASE_URL/);
  assert.equal(loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/progress', PORT: '10000' }).port, 10000);
  assert.equal(loadConfig({ TRUST_PROXY: '1' }).trustProxy, 1);
  assert.equal(loadConfig({}).trustProxy, false);
  for (const port of ['', '0', '-1', '65536', '3001oops', '1.5']) assert.throws(() => loadConfig({ PORT: port }), /PORT/);
  for (const url of ['sqlite:///data.db', 'bad', 'postgresql://localhost']) assert.throws(() => loadConfig({ DATABASE_URL: url }), /DATABASE_URL/);
  for (const hours of ['', '0', '-1', '721', '1.5', 'forever']) assert.throws(() => loadConfig({ SESSION_TTL_HOURS: hours }), /SESSION_TTL_HOURS/);
  for (const origin of ['*', 'https://app.example.com/', 'https://app.example.com/path', 'ftp://example.com']) assert.throws(() => loadConfig({ CORS_ORIGINS: origin }));
});

test('migrations are repeatable and readiness detects a disconnected database', async (t) => {
  const { url, db } = await serve(t);
  await initializeDatabase(db);
  const healthy = await fetch(`${url}/health`);
  assert.equal(healthy.status, 200);
  assert.deepEqual(await healthy.json(), { status: 'ok' });
  assert.equal(healthy.headers.get('x-powered-by'), null);
  assert.equal((await fetch(`${url}/ready`)).status, 200);
  await db.end();
  assert.equal((await fetch(`${url}/ready`)).status, 503);
});

test('all progress operations reject missing and incorrect credentials in every environment', async (t) => {
  const { url } = await serve(t);
  for (const method of ['GET', 'PUT', 'DELETE']) {
    for (const supplied of ['', 'Bearer wrong-token', `Basic ${token}`, `Bearer ${'b'.repeat(43)}`]) {
      const response = await fetch(`${url}/api/progress/alice`, { method, headers: { Authorization: supplied } });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { message: 'Unauthorized' });
    }
  }
});

test('save, update, user isolation and deletion preserve the API contract', async (t) => {
  const { url } = await serve(t);
  const headers = { Authorization: authorization, 'Content-Type': 'application/json' };
  for (const snapshot of [{ step: 1, answers: ['a'] }, { step: 2, complete: true }, ['array', 1]]) {
    assert.equal((await fetch(`${url}/api/progress`, { method: 'PUT', headers, body: JSON.stringify(snapshot) })).status, 200);
    const result = await fetch(`${url}/api/progress/alice`, { headers });
    assert.deepEqual(await result.json(), snapshot);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert.equal((await fetch(`${url}/api/progress/bob`, { method, headers, ...(method === 'PUT' ? { body: '{}' } : {}) })).status, 403);
  }
  assert.equal((await fetch(`${url}/api/progress`, { method: 'DELETE', headers })).status, 204);
  assert.equal((await fetch(`${url}/api/progress/alice`, { headers })).status, 404);
});

test('invalid JSON, missing snapshots, long identifiers and oversized bodies are rejected', async (t) => {
  const { url } = await serve(t);
  const headers = { Authorization: authorization, 'Content-Type': 'application/json' };
  for (const body of ['{broken', 'null', '123', '"text"', '']) {
    const response = await fetch(`${url}/api/progress`, { method: 'PUT', headers, body });
    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type'), /json/);
  }
  assert.equal((await fetch(`${url}/api/progress/${'x'.repeat(256)}`, { headers })).status, 400);
  assert.equal((await fetch(`${url}/api/progress`, { method: 'PUT', headers, body: JSON.stringify({ value: 'x'.repeat(5 * 1024 * 1024) }) })).status, 413);
});

test('production CORS preserves existing origins and permits only the exact configured frontend', async (t) => {
  const existingOrigins = ['https://app.example.com', ...loadConfig({}).corsOrigins];
  const config = loadConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://localhost/progress_test',
    CORS_ORIGINS: `${existingOrigins.join(',')}, ${frontendOrigin}`,
  });
  assert.deepEqual(config.corsOrigins, [...existingOrigins, frontendOrigin]);
  assert.throws(() => loadConfig({ CORS_ORIGINS: `${frontendOrigin}/` }), /CORS_ORIGINS/);
  const { url } = await serve(t, { config });
  const routes = [
    ['POST', '/api/auth/register'],
    ['POST', '/api/auth/login'],
    ['GET', '/api/auth/me'],
    ['POST', '/api/auth/logout'],
    ['GET', '/api/progress'],
    ['PUT', '/api/progress'],
    ['DELETE', '/api/progress'],
  ];
  for (const origin of config.corsOrigins) {
    for (const [method, route] of routes) {
      // Preflight must work without a session, before auth rejects the actual request.
      const preflight = await fetch(url + route, { method: 'OPTIONS', headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.deepEqual(preflight.headers.get('access-control-allow-methods').split(',').map((value) => value.trim()).sort(), ['DELETE', 'GET', 'POST', 'PUT']);
      assert.deepEqual(preflight.headers.get('access-control-allow-headers').toLowerCase().split(',').map((value) => value.trim()).sort(), ['authorization', 'content-type']);
      assert.match(preflight.headers.get('vary'), /Origin/i);
    }
    const me = await fetch(`${url}/api/auth/me`, { headers: { Origin: origin, Authorization: authorization } });
    assert.equal(me.status, 200);
    assert.equal(me.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(await me.json(), { user: { id: 'alice', email: 'alice@example.com' } });
  }
  for (const [method, route] of routes.filter(([, route]) => !['/api/auth/register', '/api/auth/login'].includes(route))) {
    const response = await fetch(url + route, { method, headers: { Origin: frontendOrigin } });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('access-control-allow-origin'), frontendOrigin);
    assert.deepEqual(await response.json(), { message: 'Unauthorized' });
  }
  for (const route of ['/api/auth/register', '/api/auth/login']) {
    const response = await fetch(url + route, { method: 'POST', headers: { Origin: frontendOrigin, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('access-control-allow-origin'), frontendOrigin);
  }
  const headers = { Origin: frontendOrigin, Authorization: authorization, 'Content-Type': 'application/json' };
  const saved = await fetch(`${url}/api/progress`, { method: 'PUT', headers, body: '{"step":3}' });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('access-control-allow-origin'), frontendOrigin);
  const loaded = await fetch(`${url}/api/progress`, { headers });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.headers.get('access-control-allow-origin'), frontendOrigin);
  assert.deepEqual(await loaded.json(), { step: 3 });
  const deleted = await fetch(`${url}/api/progress`, { method: 'DELETE', headers });
  assert.equal(deleted.status, 204);
  assert.equal(deleted.headers.get('access-control-allow-origin'), frontendOrigin);
  const missing = await fetch(`${url}/api/progress`, { headers });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('access-control-allow-origin'), frontendOrigin);

  for (const origin of ['https://other.example.com', 'https://other-app.vercel.app', `${frontendOrigin}.evil.example`]) {
    for (const [, route] of routes) {
      const preflight = await fetch(url + route, { method: 'OPTIONS', headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      } });
      assert.equal(preflight.headers.get('access-control-allow-origin'), null);
    }
    const denied = await fetch(`${url}/api/auth/me`, { headers: { Origin: origin, Authorization: authorization } });
    assert.equal(denied.status, 200);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    const unauthorized = await fetch(`${url}/api/progress`, { headers: { Origin: origin } });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('access-control-allow-origin'), null);
  }
});

test('unexpected storage errors return generic JSON without leaking internals', async (t) => {
  const { url, db } = await serve(t);
  await db.query('DROP TABLE progress');
  const result = await fetch(`${url}/api/progress`, { headers: { Authorization: authorization } });
  assert.equal(result.status, 500);
  assert.deepEqual(await result.json(), { message: 'Internal server error' });
});

test('Gmail registration normalizes email, hashes passwords and stores only a session hash', async (t) => {
  const { url, db } = await serve(t);
  const registered = await post(url, '/api/auth/register', { email: ' Learner@Gmail.com ', password });
  assert.equal(registered.status, 201);
  const session = await registered.json();
  assert.equal(session.user.email, 'learner@gmail.com');
  assert.match(session.user.id, /^[a-f0-9-]{36}$/);
  assert.equal(session.token.length, 43);
  assert.ok(Date.parse(session.expiresAt) > Date.now());
  assert.deepEqual(Object.keys(session.user).sort(), ['email', 'id']);
  const user = (await db.query('SELECT password_hash FROM users WHERE id = $1', [session.user.id])).rows[0];
  assert.notEqual(user.password_hash, password);
  assert.match(user.password_hash, /^scrypt\$/);
  const stored = (await db.query('SELECT token_hash FROM sessions WHERE user_id = $1', [session.user.id])).rows[0];
  assert.equal(stored.token_hash, hashToken(session.token));
  assert.notEqual(stored.token_hash, session.token);
  const me = await fetch(`${url}/api/auth/me`, { headers: { Authorization: `Bearer ${session.token}` } });
  assert.deepEqual(await me.json(), { user: session.user });
  assert.equal((await post(url, '/api/auth/register', { email: 'LEARNER@gmail.com', password })).status, 409);
});

test('registration validates input, limits auth JSON size and throttles attempts', async (t) => {
  const { url } = await serve(t);
  for (const body of [{}, { email: 'bad', password }, { email: 'a@gmail.com', password: 'short' }, { email: 'a@gmail.com', password: 'x'.repeat(129) }]) {
    assert.equal((await post(url, '/api/auth/register', body)).status, 400);
  }
  assert.equal((await post(url, '/api/auth/register', { email: 'a@gmail.com', password, extra: 'x'.repeat(9000) })).status, 413);
  for (let i = 0; i < 16; i++) assert.equal((await post(url, '/api/auth/login', {})).status, 400);
  const limited = await post(url, '/api/auth/login', {});
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get('retry-after'));
});

test('simultaneous duplicate registrations create exactly one account and session', async (t) => {
  const { url, db } = await serve(t);
  const responses = await Promise.all([1, 2].map(() => post(url, '/api/auth/register', { email: 'duplicate@gmail.com', password })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM users WHERE email = $1', ['duplicate@gmail.com'])).rows[0].count, 1);
});

test('login rejects invalid passwords, logout revokes only its session, and expiry is enforced', async (t) => {
  const { url, db } = await serve(t);
  const registered = await (await post(url, '/api/auth/register', { email: 'login@gmail.com', password })).json();
  for (const email of ['login@gmail.com', 'absent@gmail.com']) {
    const response = await post(url, '/api/auth/login', { email, password: 'Incorrect-password' });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { message: 'Invalid email or password' });
  }
  const login = await post(url, '/api/auth/login', { email: 'LOGIN@gmail.com', password });
  assert.equal(login.status, 200);
  const second = await login.json();
  assert.notEqual(second.token, registered.token);
  assert.equal((await post(url, '/api/auth/logout', {}, registered.token)).status, 204);
  assert.equal((await fetch(`${url}/api/auth/me`, { headers: { Authorization: `Bearer ${registered.token}` } })).status, 401);
  assert.equal((await fetch(`${url}/api/auth/me`, { headers: { Authorization: `Bearer ${second.token}` } })).status, 200);
  await db.query('UPDATE sessions SET expires_at = $1 WHERE token_hash = $2', [Date.now() - 1, hashToken(second.token)]);
  assert.equal((await fetch(`${url}/api/auth/me`, { headers: { Authorization: `Bearer ${second.token}` } })).status, 401);
});

test('two real accounts cannot read, overwrite or delete each other\'s progress', async (t) => {
  const { url } = await serve(t);
  const alice = await (await post(url, '/api/auth/register', { email: 'one@gmail.com', password })).json();
  const bob = await (await post(url, '/api/auth/register', { email: 'two@gmail.com', password })).json();
  const headers = { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${url}/api/progress`, { method: 'PUT', headers, body: '{"step":4}' })).status, 200);
  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert.equal((await fetch(`${url}/api/progress/${alice.user.id}`, { method, headers: { ...headers, Authorization: `Bearer ${bob.token}` }, ...(method === 'PUT' ? { body: '{"step":99}' } : {}) })).status, 403);
  }
  assert.deepEqual(await (await fetch(`${url}/api/progress`, { headers })).json(), { step: 4 });
});

test('accounts, sessions and progress survive opening a fresh database connection', async (t) => {
  const storage = await database(t);
  const first = await serve(t, { storage });
  const session = await (await post(first.url, '/api/auth/register', { email: 'persistent@gmail.com', password })).json();
  const headers = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${first.url}/api/progress`, { method: 'PUT', headers, body: '{"step":3}' })).status, 200);
  const reopened = createDatabase(storage.databaseUrl);
  t.after(() => reopened.end());
  await initializeDatabase(reopened);
  const second = await serve(t, { storage: { db: reopened, databaseUrl: storage.databaseUrl } });
  assert.deepEqual(await (await fetch(`${second.url}/api/progress`, { headers })).json(), { step: 3 });
  assert.deepEqual(await (await fetch(`${second.url}/api/auth/me`, { headers })).json(), { user: session.user });
});

test('compiled production entrypoint starts, serves traffic and drains on SIGTERM', { timeout: 20000 }, async (t) => {
  const storage = await database(t);
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const child = spawn(process.execPath, ['-e', `require('./dist/index'); process.on('SIGTERM', () => { if (process.connected) process.disconnect(); }); process.on('message', () => process.emit('SIGTERM'));`], {
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: storage.databaseUrl },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'close'); }
  });
  let logs = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timeout: ${logs}`)), 10000);
    child.stdout.on('data', (data) => { logs += data; if (logs.includes('Backend listening')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', (data) => { logs += data; });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Early exit ${code}: ${logs}`)); });
  });
  assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 200);
  const closed = once(child, 'close');
  if (process.platform === 'win32') child.send('shutdown'); else child.kill('SIGTERM');
  const [code] = await closed;
  assert.equal(code, 0, logs);
  assert.match(logs, /Received SIGTERM/);
});
