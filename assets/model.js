import { parseGLB, disposeModel } from './engine.js';
import { schemes } from './presets.js';

export async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.error || '请求失败，请稍后重试'), { status: response.status });
  }
  return response;
}

export async function configuration(token) {
  // Keep the original read-only 90B preview available on GitHub Pages.
  if (!token && location.hostname.endsWith('.github.io')) return { id: '90b', name: '90B' };
  const response = await request('api/model', token ? { headers: { Authorization: 'Bearer ' + token } } : {});
  return response.json();
}

export async function published(token) {
  const config = await configuration(token);
  return fromConfig(config);
}

export async function fromConfig(config) {
  const path = config.id === '90b' ? 'assets/90b.glb' : 'api/models/' + config.id + '.glb';
  const data = await (await request(path)).blob();
  return load(new File([data], config.name + '.glb'), config);
}

// By default the GLB loader groups meshes sharing a material. Optionally give
// each mesh its own material so two objects can be named and colored independently.
function separateMeshes(model) {
  const parts = [];
  const used = new Set();
  model.root.traverseVisible((mesh) => {
    if (!mesh.isMesh) return;
    function split(material) {
      if (!material?.visible || !material.color?.isColor) return material;
      const copy = used.has(material) ? material.clone() : material;
      used.add(material);
      const n = parts.length + 1;
      parts.push({
        id: 'part-' + n,
        label: mesh.name || material.name || '部件 ' + n,
        color: '#' + copy.color.getHexString(),
        materials: [copy],
      });
      return copy;
    }
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(split) : split(mesh.material);
  });
  return parts;
}

function screen(model) {
  const bright = model.parts.find((p) => p.label === '显示亮段').materials;
  const dim = model.parts.find((p) => p.label === '显示暗段').materials;
  const original = dim.map((m) => ({ color: m.color.clone(), emissive: m.emissive.clone() }));
  const segments = [];
  model.root.traverse((mesh) => {
    if (mesh.isMesh && (bright.includes(mesh.material) || dim.includes(mesh.material))) {
      mesh.raycast = () => {};
      segments.push(mesh);
    }
  });
  model.parts = model.parts.filter((p) => Object.hasOwn(schemes[0].colors, p.label));
  return (mode) => {
    for (const mesh of segments) mesh.visible = mode !== 'off';
    dim.forEach((m, i) => {
      const source = mode === 'all' ? bright[0] : original[i];
      m.color.copy(source.color);
      m.emissive.copy(source.emissive);
    });
  };
}

export async function load(file, config = {}) {
  if (file.size > 28 * 1024 * 1024) throw new Error('GLB 最大为 28 MB');
  const model = await parseGLB(file);
  try {
    model.file = file;
    model.name = (config.name || model.name).slice(0, 80);
    model.id = config.id;
    model.separate = config.separate || false;
    if (config.id === '90b') model.screen = screen(model);
    else if (model.separate) model.parts = separateMeshes(model);
    if (model.parts.length > 1000) throw new Error('部件超过 1000 个，请合并部分材质或网格');
    const saved = new Map(config.parts?.map((p) => [p.id, p]));
    const labels = new Set();
    for (const p of model.parts) {
      p.key = p.label;
      const entry = saved.get(p.id);
      p.enabled = config.parts ? !!entry?.enabled : true;
      if (entry) p.label = entry.label;
      else {
        const name = p.label.trim().slice(0, 75) || p.id;
        p.label = name;
        for (let n = 2; labels.has(p.label); n++) p.label = name + ' ' + n;
      }
      labels.add(p.label);
      p.initial = p.color;
    }
    if (!model.parts.some((p) => p.enabled)) throw new Error('模型与部件配置不匹配');
    return model;
  } catch (error) {
    disposeModel(model.root);
    throw error;
  }
}
