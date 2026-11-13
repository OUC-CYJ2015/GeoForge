// main.js —— 应用入口：初始化 Cesium Viewer、hash 路由、页面挂载

import '../styles/app.css';
import { createViewer } from './viewer.js';
import { mountHome } from './views/home.js';
import { mountRegion } from './views/region.js';
import { mountSandbox } from './views/sandbox.js';

const mountKey = Symbol('mount');
let currentUnmount = null;

function showLoader(show) {
  const el = document.getElementById('loader');
  if (el) el.classList.toggle('hidden', !show);
}

async function init() {
  // 1. 先创建 Cesium Viewer（会触发 worker/asset 加载）
  showLoader(true);
  try {
    await createViewer();
  } catch (err) {
    const loader = document.getElementById('loader');
    loader.textContent = `初始化失败：${err.message}`;
    loader.style.color = '#F2555A';
    console.error(err);
    return;
  }
  showLoader(false);

  // 2. 路由处理
  navigate(getHash(), true);
  window.addEventListener('hashchange', () => navigate(getHash()));
}

function getHash() {
  const raw = window.location.hash || '#/';
  return raw.startsWith('#') ? raw : `#${raw}`;
}

export function navigate(hash, replace = false) {
  const target = hash.startsWith('#') ? hash : `#${hash}`;
  if (replace) {
    if (window.location.hash !== target) window.location.replace(target);
  } else if (window.location.hash !== target) {
    window.location.hash = target;
    return;
  }
  // 相同 hash 也重新挂载（用于刷新）
  route(target);
}

async function route(hash) {
  const m = hash.match(/^#\/(?:project\/([^/?#]+)|new|)?$/);
  const page = m ? (m[1] ? 'sandbox' : (hash === '#/new' ? 'region' : 'home')) : 'home';

  // 清理上一页
  if (currentUnmount) {
    try { currentUnmount(); } catch {}
    currentUnmount = null;
  }

  // 隐藏所有 data-view 根节点（由各页面自己创建）
  const uiRoot = document.getElementById('uiRoot');
  // 上一页 DOM 由各页面 dispose 清理，这里只清理顶层路由切换残留
  const staleTopBars = uiRoot.querySelectorAll('[data-view]');
  staleTopBars.forEach(n => { if (n._pageRef !== page) n.remove(); });

  try {
    let handle;
    if (page === 'home') handle = await mountHome();
    else if (page === 'region') handle = await mountRegion();
    else if (page === 'sandbox') handle = await mountSandbox(m[1]);
    else handle = await mountHome();
    currentUnmount = handle && handle.dispose ? handle.dispose : null;
  } catch (err) {
    console.error('Route error', err);
    // 页面挂载失败也能恢复
    currentUnmount = null;
    navigate('#/', true);
  }
}

init();
