import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.js';
import { createStorage } from '../storage.js';

const password = 'temporary-test-password';
const initial = {
  name: '新产品',
  separate: false,
  parts: [
    { id: 'part-1', label: '外壳', enabled: true },
    { id: 'part-2', label: '固定饰条', enabled: false },
  ],
};
async function setup(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'model-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function start() {
    const storage = await createStorage({ directory });
    const server = makeServer({ storage, password, ...options });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port;
    return (path, opts) => fetch(url + path, opts);
  }
  const call = await start();
  const login = (value = password) =>
    call('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: value }),
    });
  const auth = async () => ({ Authorization: 'Bearer ' + (await (await login()).json()).token });
  const publish = (headers, config, file, id = '90b') => {
    const body = new FormData();
    body.set('config', JSON.stringify(config));
    body.set('id', id);
    if (file) body.set('file', new Blob([file]), 'model.glb');
    return call('/api/publish', { method: 'POST', headers, body });
  };
  return { call, login, auth, publish, start };
}

test('management is disabled with no password or missing cloud storage', async (t) => {
  for (const options of [{ password: null }, { cloudNeedsBucket: true }]) {
    const { login, call } = await setup(t, options);
    assert.equal((await login()).status, 503);
    assert.equal((await call('/api/model')).status, 200);
  }
});

test('only signed-in administrators can publish and server files stay private', async (t) => {
  const { call, login, publish } = await setup(t);
  assert.equal((await login('wrong')).status, 401);
  assert.equal((await publish({}, initial)).status, 401);
  assert.equal((await publish({ Authorization: 'Bearer 9999999999999.invalid' }, initial)).status, 401);
  for (const path of ['/.env', '/data/published.json', '/server.js', '/storage.js']) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await (await call('/api/model')).json()).id, '90b');
});

test('an upload survives a new server, exposes only enabled parts and can be renamed', async (t) => {
  const { call, auth, publish, start } = await setup(t);
  const headers = await auth();
  const glb = await readFile(new URL('../assets/90b.glb', import.meta.url));
  const response = await publish(headers, initial, glb);
  assert.equal(response.status, 200);
  const model = await response.json();
  const read = await start();
  assert.equal((await (await read('/api/model')).json()).parts.length, 1);
  assert.deepEqual((await (await read('/api/model', { headers })).json()).parts, initial.parts);
  const body = await read('/api/models/' + model.id + '.glb');
  assert.deepEqual(Buffer.from(await body.arrayBuffer()), glb);
  assert.equal((await publish(headers, { ...initial, name: '更新后' }, null, model.id)).status, 200);
  assert.equal((await (await call('/api/model')).json()).name, '更新后');
  assert.equal((await publish(headers, initial, null, 'stale')).status, 409);
});

test('invalid uploads and invalid names leave the previous publication untouched', async (t) => {
  const { call, auth, publish } = await setup(t);
  const headers = await auth();
  assert.equal((await publish(headers, initial)).status, 200);
  assert.equal((await publish(headers, initial, Buffer.from('bad model'))).status, 400);
  for (const parts of [
    [],
    [{ ...initial.parts[0], enabled: false }],
    [{ ...initial.parts[0], label: ' ' }],
    [initial.parts[0], { ...initial.parts[0], id: 'part-2' }],
  ]) {
    assert.equal((await publish(headers, { name: 'invalid', parts })).status, 400);
  }
  assert.equal((await (await call('/api/model')).json()).name, initial.name);
});
