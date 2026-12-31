import { createServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStorage } from './storage.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const maxSize = 28 * 1024 * 1024;
const sha256 = (data) => createHash('sha256').update(data).digest();
const equal = (a, b) => timingSafeEqual(sha256(a), sha256(b));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.txt': 'text/plain; charset=utf-8',
};
class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function check(ok, message, status = 400) {
  if (!ok) throw new RequestError(status, message);
}
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    check(size <= limit, '上传内容过大，GLB 最大为 28 MB', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError(400, '数据格式错误');
  }
}
function validateGLB(bytes) {
  const message = '请上传有效的 GLB 2.0 文件';
  check(bytes.length <= maxSize, 'GLB 最大为 28 MB', 413);
  check(
    bytes.length >= 20 &&
      bytes.toString('ascii', 0, 4) === 'glTF' &&
      bytes.readUInt32LE(4) === 2 &&
      bytes.readUInt32LE(8) === bytes.length &&
      bytes.toString('ascii', 16, 20) === 'JSON',
    message,
  );
  const end = 20 + bytes.readUInt32LE(12);
  check(end <= bytes.length && end % 4 === 0, message);
  const gltf = parseJSON(bytes.toString('utf8', 20, end));
  check(
    gltf?.asset?.version === '2.0' &&
      Array.isArray(gltf.meshes) &&
      gltf.meshes.some((m) => m?.primitives?.length),
    message,
  );
  for (const list of [gltf.buffers, gltf.images]) {
    check(
      !list || (Array.isArray(list) && list.every((item) => item && (!item.uri || /^data:/i.test(item.uri)))),
      '请将所有资源嵌入 GLB',
    );
  }
  if (end < bytes.length) {
    check(
      end + 8 <= bytes.length &&
        bytes.readUInt32LE(end) + end + 8 === bytes.length &&
        bytes.toString('ascii', end + 4, end + 8) === 'BIN\0',
      message,
    );
  }
}
function validateConfig(config) {
  const name = typeof config?.name === 'string' && config.name.trim();
  check(name && name.length <= 80, '请填写模型名称，最多 80 个字符');
  check(
    Array.isArray(config.parts) && config.parts.length > 0 && config.parts.length <= 1000,
    '模型应包含 1 至 1000 个部件',
  );
  const labels = new Set();
  const ids = new Set();
  const parts = config.parts.map((part) => {
    check(
      typeof part?.id === 'string' &&
        /^part-[1-9]\d{0,3}$/.test(part.id) &&
        !ids.has(part.id) &&
        typeof part.enabled === 'boolean',
      '部件标识错误',
    );
    ids.add(part.id);
    const label = typeof part.label === 'string' && part.label.trim();
    check(label && label.length <= 80, '请填写部件名称，最多 80 个字符');
    if (part.enabled) {
      check(!labels.has(label), '可换色部件名称不能重复');
      labels.add(label);
    }
    return { id: part.id, label, enabled: part.enabled };
  });
  check(labels.size, '请至少开放一个换色部件');
  return { name, parts, separate: config.separate === true };
}

export function makeServer({ storage, password, cloudNeedsBucket = false }) {
  const defaultModel = { id: '90b', name: '90B', parts: null, separate: false };
  const current = async () => JSON.parse(await storage.read('published.json')) ?? defaultModel;
  const signature = (expiry) =>
    createHmac('sha256', password)
      .update('admin:' + expiry)
      .digest('base64url');
  const failures = new Map();
  const checkAdmin = (req) => {
    check(password, '管理入口未启用，请配置 ADMIN_PASSWORD', 503);
    const [, expiry, mac] = /^Bearer (\d+)\.([\w-]+)$/.exec(req.headers.authorization || '') || [];
    check(Number(expiry) > Date.now() && equal(mac, signature(expiry)), '登录已过期，请重新登录', 401);
  };
  return createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (data, type = 'application/json') => {
      res.setHeader('Content-Type', type);
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    try {
      if (req.method === 'GET' && path === '/admin/') {
        res.writeHead(308, { Location: '/admin' });
        return res.end();
      }
      if (req.method === 'POST' && path === '/api/login') {
        check(password, '管理入口未启用，请在服务端设置至少 12 位的 ADMIN_PASSWORD', 503);
        check(!cloudNeedsBucket, '请先设置 MODEL_BUCKET，以便持久保存已发布的模型', 503);
        check(req.headers['content-type'] === 'application/json', '请求格式错误');
        const ip = req.socket.remoteAddress;
        const now = Date.now();
        for (const [key, item] of failures) if (item.until <= now) failures.delete(key);
        const attempts = failures.get(ip) || { count: 0, until: now + 60000 };
        check(attempts.count < 10, '尝试次数过多，请稍后再试', 429);
        const input = parseJSON(await body(req, 4096));
        if (typeof input?.password !== 'string' || !equal(input.password, password)) {
          attempts.count++;
          failures.set(ip, attempts);
          throw new RequestError(401, '管理员密码不正确');
        }
        failures.delete(ip);
        const expiry = String(now + 8 * 3600000);
        return send({ token: expiry + '.' + signature(expiry) });
      }
      if (req.method === 'GET' && path === '/api/model') {
        const model = await current();
        if (req.headers.authorization) checkAdmin(req);
        else if (model.parts) model.parts = model.parts.filter((p) => p.enabled);
        return send(model);
      }
      if (req.method === 'GET' && /^\/api\/models\/[a-f0-9]{64}\.glb$/.test(path)) {
        const key = path.split('/').pop();
        check(key === (await current()).id + '.glb', '模型已更新，请刷新页面', 404);
        const bytes = await storage.read(key);
        check(bytes, '未找到已发布的模型', 404);
        return send(bytes, types['.glb']);
      }
      if (req.method === 'POST' && path === '/api/publish') {
        checkAdmin(req);
        check(!cloudNeedsBucket, '请配置 MODEL_BUCKET', 503);
        const type = req.headers['content-type'];
        check(type?.startsWith('multipart/form-data;'), '请选择 GLB 和部件配置');
        const bytes = await body(req, maxSize + 512 * 1024);
        const form = await new Response(bytes, { headers: { 'content-type': type } }).formData().catch(() => {
          throw new RequestError(400, '无法读取上传数据');
        });
        const config = validateConfig(parseJSON(form.get('config')));
        const file = form.get('file');
        const previous = await current();
        let id;
        if (file) {
          check(/\.glb$/i.test(file.name), '请选择 GLB 文件');
          const data = Buffer.from(await file.arrayBuffer());
          validateGLB(data);
          id = sha256(data).toString('hex');
          await storage.write(id + '.glb', data);
        } else if (form.get('sample') === '90b') {
          id = '90b';
        } else {
          id = previous.id;
          check(id === form.get('id'), '线上模型已更换，请刷新页面', 409);
        }
        if (id === '90b') {
          check(
            !config.separate && config.parts.every((p) => Number(p.id.slice(5)) <= 13),
            '90B 部件配置有误',
          );
        }
        const published = { ...config, id, updatedAt: new Date().toISOString() };
        await storage.write('published.json', JSON.stringify(published));
        if (previous.id && previous.id !== '90b' && previous.id !== id && storage.remove) {
          await storage.remove(previous.id + '.glb').catch((error) => {
            console.warn('清理旧模型失败:', error);
          });
        }
        return send(published);
      }
      if (req.method === 'GET') {
        const file = ['/', '/admin', '/index.html'].includes(path) ? '/index.html' : path;
        const type = types[extname(file)];
        if (file === '/index.html' || (type && /^\/assets\/[\w-]+\.\w+$/.test(file))) {
          const data = await readFile(root + file);
          res.setHeader('Cache-Control', 'no-cache');
          return send(data, type);
        }
      }
      throw new RequestError(404, '页面不存在');
    } catch (error) {
      if (error instanceof RequestError) {
        res.statusCode = error.status;
        return send({ error: error.message });
      }
      if (error.code === 'ENOENT') {
        res.statusCode = 404;
        return send({ error: '文件不存在' });
      }
      console.error(error);
      res.statusCode = 500;
      send({ error: '服务暂时不可用，请检查存储配置后重试' });
    }
  });
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (existsSync('.env')) process.loadEnvFile();
  const {
    PORT = 3000,
    ADMIN_PASSWORD,
    MODEL_BUCKET,
    FIRESTORE_DATABASE,
    STORAGE_BACKEND,
    DATA_DIR = 'data',
    K_SERVICE,
  } = process.env;
  const password = ADMIN_PASSWORD?.trim().length >= 12 ? ADMIN_PASSWORD : null;
  if (!password) console.warn('未设置至少 12 位的 ADMIN_PASSWORD，管理入口已关闭。');
  const useFirestore =
    !MODEL_BUCKET &&
    (STORAGE_BACKEND === 'firestore' ||
      !!FIRESTORE_DATABASE ||
      (!!K_SERVICE && STORAGE_BACKEND !== 'local'));
  const storage = await createStorage({
    bucket: MODEL_BUCKET,
    firestore: useFirestore,
    firestoreDatabase: FIRESTORE_DATABASE,
    directory: DATA_DIR,
  });
  makeServer({
    storage,
    password,
    cloudNeedsBucket: !!K_SERVICE && !MODEL_BUCKET && !useFirestore,
  }).listen(Number(PORT), '0.0.0.0', () => console.log('http://localhost:' + PORT));
}
