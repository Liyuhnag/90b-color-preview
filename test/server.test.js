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

function createMockFirestore() {
  const docs = new Map();
  let readCount = 0;

  const makeSnap = (path, id) => {
    const value = docs.get(path);
    return {
      id,
      exists: value !== undefined,
      data: () => value,
      get: (field) => value?.[field],
    };
  };

  const makeDocRef = (path, id) => ({
    path,
    id,
    async get() {
      readCount++;
      return makeSnap(path, id);
    },
    async set(data) {
      if (data?.data && data.data.length > 900 * 1024) {
        throw new Error('Document exceeds 1 MiB Firestore limit');
      }
      docs.set(path, data);
    },
    async delete() {
      docs.delete(path);
    },
    collection(sub) {
      return makeCollection(`${path}/${sub}`);
    },
  });

  const makeCollection = (prefix) => ({
    doc(id) {
      return makeDocRef(`${prefix}/${id}`, id);
    },
  });

  return {
    docs,
    getReadCount: () => readCount,
    resetReadCount: () => {
      readCount = 0;
    },
    collection(name) {
      return makeCollection(name);
    },
    async getAll(...refs) {
      readCount += refs.length;
      // Return snapshots in reversed order to verify index-based reassembly.
      return refs.map((ref) => makeSnap(ref.path, ref.id)).reverse();
    },
    batch() {
      const deletes = [];
      return {
        delete(ref) {
          deletes.push(ref.path);
        },
        async commit() {
          for (const path of deletes) docs.delete(path);
        },
      };
    },
  };
}

function makeTinyGLB(label = 'MeshA') {
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: label }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 3 }],
  };
  const str = JSON.stringify(gltf);
  const json = Buffer.from(str.padEnd(Math.ceil(str.length / 4) * 4));
  const data = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  return Buffer.concat([
    Buffer.from(new Uint32Array([0x46546c67, 2, json.length + data.length + 28, json.length, 0x4e4f534a]).buffer),
    json,
    Buffer.from(new Uint32Array([36, 0x004e4942]).buffer),
    data,
  ]);
}

test('firestore storage chunks large GLBs, caches reads, survives restart, and cleans up old blobs', async (t) => {
  const mockDb = createMockFirestore();
  async function startInstance() {
    const storage = await createStorage({ firestoreClient: mockDb });
    const server = makeServer({ storage, password });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port;
    return (path, opts) => fetch(url + path, opts);
  }

  const call = await startInstance();
  const token = (
    await (
      await call('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
    ).json()
  ).token;
  const headers = { Authorization: 'Bearer ' + token };

  const publish = (config, file, extra = {}) => {
    const body = new FormData();
    body.set('config', JSON.stringify(config));
    if (extra.id) body.set('id', extra.id);
    if (extra.sample) body.set('sample', extra.sample);
    if (file) body.set('file', new Blob([file]), 'model.glb');
    return call('/api/publish', { method: 'POST', headers, body });
  };

  // Upload full ~9.5 MB GLB (split into 20 chunks of 512 KiB).
  const largeGlb = await readFile(new URL('../assets/90b.glb', import.meta.url));
  const res1 = await publish(initial, largeGlb);
  assert.equal(res1.status, 200);
  const model1 = await res1.json();

  // Start a cold server instance sharing the same Firestore database.
  const cold = await startInstance();
  mockDb.resetReadCount();

  // Concurrent reads on a cold instance should deduplicate chunk fetches.
  const [downloadA, downloadB] = await Promise.all([
    cold('/api/models/' + model1.id + '.glb'),
    cold('/api/models/' + model1.id + '.glb'),
  ]);
  assert.equal(downloadA.status, 200);
  assert.equal(downloadB.status, 200);
  assert.deepEqual(Buffer.from(await downloadA.arrayBuffer()), largeGlb);
  assert.deepEqual(Buffer.from(await downloadB.arrayBuffer()), largeGlb);
  const expectedChunks = Math.ceil(largeGlb.length / (512 * 1024));
  // 2 current() checks + 1 manifest read + expectedChunks reads (NOT 2 * expectedChunks).
  assert.equal(mockDb.getReadCount(), 2 + 1 + expectedChunks);

  // Subsequent read on the warm instance should hit memory cache (only 1 published.json check).
  mockDb.resetReadCount();
  const warmDownload = await cold('/api/models/' + model1.id + '.glb');
  assert.equal(warmDownload.status, 200);
  assert.equal(mockDb.getReadCount(), 1);

  // Renaming without uploading a new GLB keeps the blob and chunks intact.
  const renameRes = await publish({ ...initial, name: '改名后' }, null, { id: model1.id });
  assert.equal(renameRes.status, 200);
  assert.ok(mockDb.docs.has(`color_preview/${model1.id}.glb`));

  // Uploading a new small GLB replaces published model and removes the old chunked GLB.
  const tinyGlb = makeTinyGLB('Second');
  const res2 = await publish({ ...initial, name: '新小模型' }, tinyGlb);
  assert.equal(res2.status, 200);
  const model2 = await res2.json();
  assert.equal(mockDb.docs.has(`color_preview/${model1.id}.glb`), false);
  for (const key of mockDb.docs.keys()) {
    assert.ok(!key.startsWith(`color_preview/${model1.id}.glb/`), `stale chunk remained: ${key}`);
  }
  assert.deepEqual(Buffer.from(await (await cold('/api/models/' + model2.id + '.glb')).arrayBuffer()), tinyGlb);

  // Switching back to built-in 90b removes the previous custom GLB.
  const resetRes = await publish(initial, null, { sample: '90b' });
  assert.equal(resetRes.status, 200);
  assert.equal(mockDb.docs.has(`color_preview/${model2.id}.glb`), false);
});

test('firestore storage returns null when a chunk is missing', async () => {
  const mockDb = createMockFirestore();
  const storage = await createStorage({ firestoreClient: mockDb });
  const large = Buffer.alloc(600 * 1024, 7);
  await storage.write('abc.glb', large);

  // Fresh instance with one chunk missing should return null rather than corrupt data.
  mockDb.docs.delete('color_preview/abc.glb/chunks/0001');
  const coldStorage = await createStorage({ firestoreClient: mockDb });
  assert.equal(await coldStorage.read('abc.glb'), null);
});
