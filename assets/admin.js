import { load, published, request, fromConfig } from './model.js';

const $ = (id) => document.getElementById(id);

export function createEditor({ mount, mode, viewer }) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <dialog id="login" aria-labelledby="login-title">
      <form id="login-form">
        <h2 id="login-title">模型管理</h2>
        <p>登录后可上传模型、命名部件和发布配色页。</p>
        <label for="password">管理员密码</label>
        <input type="password" id="password" required autocomplete="current-password" autofocus>
        <p role="alert" id="login-error" hidden></p>
        <button class="primary" id="sign-in">登录</button>
        <a href="/">返回配色页</a>
      </form>
    </dialog>`,
  );
  $('live').insertAdjacentHTML(
    'beforeend',
    `
    <aside class="panel" id="editor" hidden>
      <div class="options">
        <section class="intro">
          <div><h2>当前模型</h2><p id="filename"></p></div>
          <button id="upload" class="upload">上传 GLB</button>
          <input type="file" id="file" accept=".glb" hidden>
        </section>
        <div class="file-info"><span>GLB 2.0 · 最大 28 MB</span><button class="quiet" id="sample">载入 90B 示例</button></div>
        <label for="model-name">模型名称</label>
        <input id="model-name" maxlength="80" autocomplete="off">
        <label class="split" hidden><input type="checkbox" id="separate">按网格拆分共用材质的部件</label>
        <div class="section-title">
          <h2>部件设置 <small id="amount"></small></h2>
          <button id="toggle-all" class="quiet">全部关闭</button>
        </div>
        <p class="help">点击模型定位部件，修改名称。勾选的部件允许用户换色。</p>
        <div id="rows"></div>
      </div>
      <footer class="purchase">
        <p id="status" role="status"></p>
        <button id="publish" class="primary">发布到用户页</button>
      </footer>
    </aside>`,
  );
  let token,
    model,
    dirty = false,
    preview = false,
    active;
  const rows = new Map();
  let clearHighlight = () => {};
  const status = (text, error = false) => {
    $('status').textContent = text;
    $('status').classList.toggle('warning', error);
  };
  function busy(value) {
    $('live').inert = value;
    $('admin-actions').inert = value;
  }
  function login() {
    $('login').showModal();
    $('password').focus();
  }
  $('login').oncancel = (e) => e.preventDefault();
  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('sign-in').disabled = true;
    $('login-error').hidden = true;
    try {
      const result = await request('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('password').value }),
      });
      token = (await result.json()).token;
      $('password').value = '';
      if (!model) {
        try {
          install(await published(token));
        } catch (error) {
          // An unreadable published asset must not lock the owner out of uploading a replacement.
          if (error.status === 401) throw error;
          install(await fromConfig({ id: '90b', name: '90B' }));
          dirty = true;
          status('线上模型读取失败，当前显示 90B 示例，可重新上传。' + error.message, true);
        }
      }
      $('login').close();
      $('admin-actions').hidden = false;
    } catch (error) {
      $('login-error').textContent = error.message;
      $('login-error').hidden = false;
    } finally {
      $('sign-in').disabled = false;
    }
  };
  function discard() {
    return !dirty || confirm('将放弃未发布的修改，确定继续吗？');
  }
  $('logout').onclick = () => {
    if (!discard()) return;
    dirty = false;
    token = null;
    location.replace('/');
  };
  window.addEventListener('beforeunload', (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  function count() {
    const n = model.parts.filter((p) => p.enabled).length;
    $('amount').textContent = n + ' / ' + model.parts.length + ' 可换色';
    $('toggle-all').textContent = n === model.parts.length ? '全部关闭' : '全部开启';
  }
  function change() {
    dirty = true;
    status('修改尚未发布');
    count();
  }
  function select(part, fromCanvas = true) {
    clearHighlight();
    active?.classList.remove('active');
    active = rows.get(part.id);
    active.classList.add('active');
    if (fromCanvas) active.scrollIntoView({ block: 'nearest' });
    const originals = part.materials.map((m) => (m.emissive || m.color).clone());
    part.materials.forEach((m) => (m.emissive || m.color).set('#fd772e'));
    viewer.invalidate();
    const timer = setTimeout(() => clearHighlight(), 850);
    clearHighlight = () => {
      clearTimeout(timer);
      part.materials.forEach((m, i) => (m.emissive || m.color).copy(originals[i]));
      viewer.invalidate();
      clearHighlight = () => {};
    };
  }
  function makeRow(part, index) {
    const row = document.createElement('div');
    row.className = 'part-row';
    row.innerHTML = `<button class="locate"><i></i></button>
      <input type="text" maxlength="80" autocomplete="off">
      <input type="checkbox" title="允许换色">`;
    const [locate, name, allowed] = row.children;
    locate.firstChild.style.background = part.initial;
    locate.title = '定位部件 ' + (index + 1) + ' · ' + part.key;
    locate.setAttribute('aria-label', locate.title);
    locate.onclick = () => select(part, false);
    name.value = part.label;
    name.setAttribute('aria-label', '部件 ' + (index + 1) + ' 名称');
    name.onfocus = () => select(part, false);
    name.oninput = () => {
      part.label = name.value;
      change();
    };
    allowed.checked = part.enabled;
    allowed.setAttribute('aria-label', '部件 ' + (index + 1) + ' 允许换色');
    allowed.onchange = () => {
      part.enabled = allowed.checked;
      change();
    };
    rows.set(part.id, row);
    return row;
  }
  function install(next) {
    clearHighlight();
    model = next;
    mount(model);
    $('filename').textContent = model.file.name;
    $('model-name').value = model.name;
    $('separate').checked = model.separate;
    $('separate').parentElement.hidden = !!model.screen;
    rows.clear();
    $('rows').replaceChildren(...model.parts.map(makeRow));
    $('editor').querySelector('.options').scrollTop = 0;
    count();
    if (next.id) status('正在编辑已发布的模型');
    else change();
  }
  $('model-name').oninput = () => {
    model.name = $('model-name').value;
    change();
  };
  $('toggle-all').onclick = () => {
    const enable = !model.parts.every((p) => p.enabled);
    for (const p of model.parts) {
      p.enabled = enable;
      rows.get(p.id).lastElementChild.checked = enable;
    }
    change();
  };
  async function replace(file, config) {
    busy(true);
    status('正在读取模型…');
    try {
      install(await load(file, config));
    } catch (error) {
      $('separate').checked = model.separate;
      status(error.message, true);
    } finally {
      busy(false);
    }
  }
  $('sample').onclick = async () => {
    if (!discard()) return;
    busy(true);
    try {
      install(await fromConfig({ id: '90b', name: '90B' }));
      change();
    } catch (error) {
      status(error.message, true);
    } finally {
      busy(false);
    }
  };
  $('upload').onclick = () => $('file').click();
  $('file').onchange = () => {
    const file = $('file').files[0];
    $('file').value = '';
    if (file && discard()) replace(file);
  };
  $('separate').onchange = () => {
    if (!confirm('切换拆分方式会重置部件名称和勾选状态，确定继续吗？')) {
      $('separate').checked = model.separate;
      return;
    }
    replace(model.file, { separate: $('separate').checked, name: model.name });
  };
  function valid() {
    const error = (text, field) => {
      status(text, true);
      field.focus();
      return false;
    };
    if (!model.name.trim()) return error('请填写模型名称', $('model-name'));
    const labels = new Set();
    for (const p of model.parts) {
      const input = rows.get(p.id).children[1];
      const label = p.label.trim();
      if (!label) return error('请填写部件名称', input);
      if (p.enabled && labels.has(label)) return error('可换色部件名称不能重复', input);
      if (p.enabled) labels.add(label);
    }
    if (!labels.size) return error('请至少开放一个换色部件', $('toggle-all'));
    return true;
  }
  $('preview').onclick = () => {
    if (!preview && !valid()) return;
    clearHighlight();
    preview = !preview;
    mode(!preview);
  };
  $('publish').onclick = async () => {
    if (!valid()) return;
    clearHighlight();
    const data = new FormData();
    data.set(
      'config',
      JSON.stringify({
        name: model.name.trim(),
        separate: model.separate,
        parts: model.parts.map(({ id, label, enabled }) => ({ id, label: label.trim(), enabled })),
      }),
    );
    if (model.id === '90b') data.set('sample', '90b');
    else if (model.id) data.set('id', model.id);
    else data.set('file', model.file);
    busy(true);
    status('正在发布…');
    try {
      const response = await request('/api/publish', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: data,
      });
      model.id = (await response.json()).id;
      dirty = false;
      status('发布成功，');
      const link = document.createElement('a');
      link.href = '/';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = '打开用户页 ↗';
      $('status').append(link);
    } catch (error) {
      status(error.message, true);
      if (error.status === 401) login();
    } finally {
      busy(false);
    }
  };
  login();
  return { select };
}
