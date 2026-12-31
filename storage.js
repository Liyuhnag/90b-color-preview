import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Model blobs are immutable. Only swap the published manifest once the upload succeeds.
export async function createStorage({ bucket, directory }) {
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
