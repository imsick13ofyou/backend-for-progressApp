const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');

async function main() {
  const base = 'http://127.0.0.1:3001';
  assert.equal((await fetch(`${base}/health`)).status, 200);
  const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `ci-${randomBytes(8).toString('hex')}@example.com`, password: randomBytes(24).toString('base64url') }),
  });
  assert.equal(registered.status, 201);
  const session = await registered.json();
  const headers = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/api/progress`, { method: 'PUT', headers, body: '{"step":2}' })).status, 200);
  // Recreate only the app; PostgreSQL and the user's session must survive.
  const recreate = spawnSync('docker', ['compose', 'up', '--force-recreate', '--wait', '--wait-timeout', '60', 'backend'], { stdio: 'inherit' });
  assert.equal(recreate.status, 0);
  assert.deepEqual(await (await fetch(`${base}/api/progress`, { headers })).json(), { step: 2 });
  assert.equal((await fetch(`${base}/api/auth/logout`, { method: 'POST', headers })).status, 204);
  assert.equal((await fetch(`${base}/api/progress`, { headers })).status, 401);
  console.log('Container checks passed: registration, persistence and logout');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
