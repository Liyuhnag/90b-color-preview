import { createViewer, disposeModel, icons } from './engine.js';
import { schemes, palette } from './presets.js';
import { published, configuration } from './model.js';

const $ = (id) => document.getElementById(id);
const admin = location.pathname === '/admin';
const canvas = $('viewer');
const stage = document.querySelector('.stage');
const select = $('mat-select');
let viewer, model, selected, editor;
let editing = false;

function fail(message) {
  $('live').hidden = true;
  $('error').textContent = message;
  $('error').hidden = false;
}

function color(part, hex) {
  part.color = hex;
  for (const material of part.materials) material.color.set(hex);
}
function resetColors() {
  for (const p of model.parts) color(p, p.initial);
  setScreen('on');
}
function setScreen(mode) {
  model.screen?.(mode);
  for (const button of $('display-mode').children) {
    button.setAttribute('aria-pressed', button.dataset.mode === mode);
  }
  viewer.invalidate();
}
function update() {
  const hex = selected.color;
  $('hex').textContent = hex.toUpperCase();
  $('color-name').textContent = palette.find((pair) => pair[1] === hex)?.[0] || '当前色';
  select.style.borderLeft = '12px solid ' + hex;
  $('colorpick').value = hex;
  for (const b of $('colors').querySelectorAll('[data-hex]'))
    b.setAttribute('aria-pressed', b.dataset.hex === hex);
  Array.from($('schemes').children).forEach((button, i) => {
    button.setAttribute(
      'aria-pressed',
      model.parts.every((p) => !p.enabled || p.color === schemes[i].colors[p.key]),
    );
  });
  viewer.invalidate();
}
function choose(id) {
  const part = model.parts.find((p) => p.id === id);
  if (!part) return;
  if (editing) return editor.select(part);
  if (!part.enabled) return;
  selected = part;
  select.value = part.id;
  update();
}

function paletteControls() {
  select.onchange = () => choose(select.value);
  for (const [name, hex] of palette) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.title = name;
    b.setAttribute('aria-label', name);
    b.dataset.hex = hex;
    b.style.setProperty('--swatch', hex);
    b.style.color = ['石墨黑', '深海蓝', '咖啡棕', '日落橙'].includes(name) ? 'white' : '#17222b';
    b.innerHTML = '<i data-lucide="check"></i>';
    b.onclick = () => {
      color(selected, hex);
      update();
    };
    $('colors').append(b);
  }
  const custom = document.createElement('label');
  custom.title = '自定义颜色';
  custom.className = 'swatch custom';
  custom.innerHTML = '<i data-lucide="plus"></i><input type="color" id="colorpick" aria-label="自定义颜色">';
  $('colors').append(custom);
  $('colorpick').oninput = (event) => {
    color(selected, event.target.value);
    update();
  };
  for (const scheme of schemes) {
    const b = document.createElement('button');
    const icon = document.createElement('span');
    icon.style.background =
      'linear-gradient(135deg,' + scheme.colors.机身 + ' 50%,' + scheme.colors.顶部装饰圈 + ' 50%)';
    b.append(icon, scheme.name);
    b.onclick = () => {
      for (const p of model.parts) if (p.enabled) color(p, scheme.colors[p.key]);
      update();
    };
    $('schemes').append(b);
  }
  for (const b of $('display-mode').children) b.onclick = () => setScreen(b.dataset.mode);
  $('reset-all').onclick = () => {
    resetColors();
    update();
  };
  for (const id of ['camera', 'save-png'])
    $(id).onclick = () => {
      const a = document.createElement('a');
      a.href = viewer.snapshot();
      a.download = model.name + '-配色.png';
      a.click();
    };
}

function onView({ zoom, playing }) {
  $('zoom').textContent = zoom + '%';
  $('out').disabled = zoom <= 60;
  $('in').disabled = zoom >= 250;
  const b = $('play');
  if (b.getAttribute('aria-pressed') !== String(playing)) {
    b.setAttribute('aria-pressed', playing);
    b.title = playing ? '暂停旋转' : '自动旋转';
    b.setAttribute('aria-label', b.title);
    b.innerHTML = playing ? '<i data-lucide="pause"></i>' : '<i data-lucide="rotate-3d"></i>';
    icons();
  }
}
function viewControls() {
  const menu = $('view-menu');
  function toggle(open) {
    menu.hidden = !open;
    $('view').setAttribute('aria-expanded', open);
  }
  function setView(name = 'default') {
    viewer.view(name);
    $('view-name').textContent = menu.querySelector('[data-view="' + name + '"]').textContent;
    toggle(false);
  }
  function expand() {
    const expanded = stage.classList.toggle('expanded');
    const b = $('expand');
    b.innerHTML = expanded ? '<i data-lucide="minimize"></i>' : '<i data-lucide="maximize"></i>';
    b.title = expanded ? '退出全屏' : '全屏预览';
    b.setAttribute('aria-label', b.title);
    document.querySelectorAll('.panel').forEach((panel) => (panel.inert = expanded));
    icons();
  }
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) $('view-name').textContent = '自由视角';
  });
  $('play').onclick = () => {
    viewer.play();
    $('view-name').textContent = '自由视角';
  };
  $('in').onclick = () => viewer.zoom(15);
  $('out').onclick = () => viewer.zoom(-15);
  $('zoom').onclick = () => viewer.zoom(100 - parseInt($('zoom').textContent));
  $('reset-view').onclick = () => setView();
  $('view').onclick = () => toggle(menu.hidden);
  menu.onclick = (e) => {
    if (e.target.dataset.view) setView(e.target.dataset.view);
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.view-selector')) toggle(false);
  });
  $('expand').onclick = expand;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!menu.hidden) toggle(false);
    else if (stage.classList.contains('expanded')) expand();
  });
}

function mode(edit) {
  editing = edit;
  resetColors();
  $('user-panel').hidden = edit;
  $('camera').hidden = edit;
  $('brand-name').textContent = edit ? '模型管理' : model.name;
  $('subtitle').textContent = edit ? '部件设置' : '外观配色预览';
  document.title = $('brand-name').textContent + ' · ' + $('subtitle').textContent;
  document.querySelector('.hint .desktop').textContent = edit
    ? '拖动旋转 · 滚轮缩放 · 点击部件定位'
    : '拖动旋转 · 滚轮缩放 · 点击部件换色';
  if (admin) {
    $('editor').hidden = !edit;
    $('preview').textContent = edit ? '预览用户页' : '返回编辑';
  }
  if (edit) return;
  const visible = model.parts.filter((p) => p.enabled);
  document.querySelector('h1').textContent = model.name;
  $('summary').textContent = '外观模型 · ' + visible.length + ' 个换色区域';
  const presets = !!model.screen;
  document.querySelector('.schemes').hidden = !presets;
  $('display').hidden = $('note').hidden = !presets;
  $(presets ? 'preset-heading' : 'part-heading').append($('reset-all'));
  select.replaceChildren(...visible.map((p) => new Option(p.label, p.id)));
  choose(visible[0].id);
}

function mount(next) {
  const previous = model;
  model = next;
  viewer.setModel(next);
  $('view-name').textContent = '自由视角';
  $('loading').hidden = true;
  $('live').inert = false;
  mode(admin);
  if (previous) disposeModel(previous.root);
}

async function start() {
  icons();
  if (!canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' })) {
    if (admin || (await configuration()).parts) {
      return fail('此模型需要 WebGL 2，请开启硬件加速或更换浏览器。');
    }
    $('brand-name').textContent = '90B';
    $('live').hidden = true;
    $('flat').hidden = false;
    document.querySelectorAll('.tones button').forEach(
      (b, i) =>
        (b.onclick = () => {
          document.querySelectorAll('.photo img').forEach((im, j) => (im.hidden = i !== j));
          document.querySelectorAll('.tones button').forEach((c) => c.setAttribute('aria-pressed', b === c));
        }),
    );
    return;
  }
  viewer = createViewer(canvas, choose, onView);
  paletteControls();
  viewControls();
  icons();
  if (admin) {
    const { createEditor } = await import('./admin.js');
    editor = createEditor({ mount, mode, viewer });
  } else {
    mount(await published());
  }
}
start().catch((error) => {
  console.error(error);
  fail(error.message || '无法加载模型，请刷新页面');
});
