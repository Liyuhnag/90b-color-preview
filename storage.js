import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const CHUNK_SIZE = 512 * 1024;
const WRITE_CONCURRENCY = 8;
const READ_BATCH = 4;
const READ_CONCURRENCY = 4;

async function runPool(items, limit, worker) {
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

function createFirestoreStorage(db, collectionName = 'color_preview') {
  const col = db.collection(collectionName);
  let cachedBlob = null;
  const inflight = new Map();

  async function readUncached(key) {
    const docRef = col.doc(key);
    const snap = await docRef.get();
    if (!snap.exists) return null;
    const meta = snap.data();
    if (!meta || typeof meta.chunks !== 'number') return null;

    let bytes;
    if (meta.chunks === 0) {
      if (!meta.data) return null;
      bytes = Buffer.from(meta.data);
    } else {
      const chunksCol = docRef.collection('chunks');
      const refs = Array.from({ length: meta.chunks }, (_, i) =>
        chunksCol.doc(String(i).padStart(4, '0')),
      );
      const batches = [];
      for (let i = 0; i < refs.length; i += READ_BATCH) {
        batches.push(refs.slice(i, i + READ_BATCH));
      }
      const buffers = new Array(meta.chunks);
      let missing = false;
      await runPool(batches, READ_CONCURRENCY, async (batchRefs) => {
        if (missing) return;
        const snaps = await db.getAll(...batchRefs);
        for (const chunkSnap of snaps) {
          const data = chunkSnap.exists ? chunkSnap.get('data') : null;
          const index = Number(chunkSnap.id);
          if (!data || !Number.isInteger(index) || index < 0 || index >= meta.chunks) {
            missing = true;
            return;
          }
          buffers[index] = Buffer.from(data);
        }
      });
      if (missing || buffers.some((chunk) => !chunk)) return null;
      bytes = Buffer.concat(buffers);
      if (typeof meta.size === 'number' && bytes.length !== meta.size) return null;
    }

    if (key.endsWith('.glb')) cachedBlob = { key, bytes };
    return bytes;
  }

  return {
    async read(key) {
      if (key.endsWith('.glb')) {
        if (cachedBlob?.key === key) return cachedBlob.bytes;
        let pending = inflight.get(key);
        if (!pending) {
          pending = readUncached(key).finally(() => inflight.delete(key));
          inflight.set(key, pending);
        }
        return pending;
      }
      return readUncached(key);
    },

    async write(key, data) {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const contentType = key.endsWith('.glb') ? 'model/gltf-binary' : 'application/json';
      const docRef = col.doc(key);

      if (bytes.length <= CHUNK_SIZE) {
        await docRef.set({
          chunks: 0,
          size: bytes.length,
          contentType,
          data: bytes,
          updatedAt: new Date().toISOString(),
        });
      } else {
        const count = Math.ceil(bytes.length / CHUNK_SIZE);
        let skipUpload = false;
        if (key.endsWith('.glb')) {
          const existing = await docRef.get();
          if (
            existing.exists &&
            existing.get('size') === bytes.length &&
            existing.get('chunks') === count
          ) {
            skipUpload = true;
          }
        }
        if (!skipUpload) {
          const chunksCol = docRef.collection('chunks');
          const indices = Array.from({ length: count }, (_, i) => i);
          await runPool(indices, WRITE_CONCURRENCY, async (i) => {
            const slice = Buffer.from(
              bytes.subarray(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, bytes.length)),
            );
            await chunksCol.doc(String(i).padStart(4, '0')).set({ index: i, data: slice });
          });
          await docRef.set({
            chunks: count,
            size: bytes.length,
            contentType,
            updatedAt: new Date().toISOString(),
          });
        }
      }

      if (key.endsWith('.glb')) cachedBlob = { key, bytes };
    },

    async remove(key) {
      if (cachedBlob?.key === key) cachedBlob = null;
      const docRef = col.doc(key);
      const snap = await docRef.get();
      if (!snap.exists) return;
      const chunks = snap.get('chunks');
      await docRef.delete();
      if (typeof chunks === 'number' && chunks > 0) {
        const chunksCol = docRef.collection('chunks');
        for (let i = 0; i < chunks; i += 200) {
          const batch = db.batch();
          const end = Math.min(i + 200, chunks);
          for (let j = i; j < end; j++) {
            batch.delete(chunksCol.doc(String(j).padStart(4, '0')));
          }
          await batch.commit();
        }
      }
    },
  };
}

// Model blobs are immutable. Only swap the published manifest once the upload succeeds.
export async function createStorage({
  bucket,
  firestore = false,
  firestoreDatabase,
  firestoreClient,
  directory,
} = {}) {
  if (bucket) {
    const { Storage } = await import('@google-cloud/storage');
    const container = new Storage().bucket(bucket);
    const file = (key) => container.file('color-preview/' + key);
    return {
      async read(key) {
        try {
          return (await file(key).download())[0];
        } catch (error) {
          if (error.code === 404) return null;
          throw error;
        }
      },
      async write(key, bytes) {
        await file(key).save(bytes, {
          resumable: false,
          contentType: key.endsWith('.glb') ? 'model/gltf-binary' : 'application/json',
        });
      },
    };
  }
  if (firestoreClient) {
    return createFirestoreStorage(firestoreClient);
  }
  if (firestore) {
    const { Firestore } = await import('@google-cloud/firestore');
    const db = new Firestore(firestoreDatabase ? { databaseId: firestoreDatabase } : {});
    return createFirestoreStorage(db);
  }
  return {
    async read(key) {
      try {
        return await readFile(join(directory, key));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(key, bytes) {
      await mkdir(directory, { recursive: true });
      const temp = join(directory, randomUUID() + '.tmp');
      await writeFile(temp, bytes);
      await rename(temp, join(directory, key));
    },
  };
}
