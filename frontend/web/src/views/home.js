// home.js —— 主界面：左侧项目列表 + 全屏二维底图

import * as Cesium from 'cesium';
import { getProjects, deleteProjectAsync } from '../api.js';
import { getViewer, flyToBBox, clearProjectEntities, morphTo2D } from '../viewer.js';
import { ringBBox } from '../geo.js';
import { toast, confirmDialog, fmtDate, fmtSqKm } from '../ui.js';
import { navigate } from '../main.js';

export async function mountHome() {
  const viewer = getViewer();
  morphTo2D(0.4);
  clearProjectEntities();

  // 清理上一次 home 挂载的 DOM
  const root = document.getElementById('uiRoot');
  root.querySelectorAll('[data-view="home"]').forEach(n => n.remove());

  // ---- 顶栏 ----
  const topBar = document.createElement('div');
  topBar.dataset.view = 'home';
  topBar.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <span class="brand-dot"></span>
        <span class="brand-name">GeoForge 地形沙盘</span>
        <span class="brand-sub">WEB CONSOLE</span>
      </div>
      <div class="top-right">
        <span class="status-chip ok" id="baseMapChip">底图可用</span>
        <button class="btn-primary" id="btnNew">+ 新建项目</button>
      </div>
    </div>
  `;
  root.appendChild(topBar);

  // ---- 左侧项目栏 ----
  const side = document.createElement('div');
  side.dataset.view = 'home';
  side.className = 'side';
  side.innerHTML = `
    <div class="side-inner">
      <div class="side-head">
        <span class="side-title">项目库</span>
        <input class="side-search" id="search" placeholder="搜索项目…" />
      </div>
      <div class="project-list" id="projectList"></div>
    </div>
    <div class="side-bottom" id="sideBottom"></div>
  `;
  root.appendChild(side);

  // ---- 空状态 / 底部提示 ----
  const emptyHint = document.createElement('div');
  emptyHint.dataset.view = 'home';
  emptyHint.className = 'empty-hint hidden';
  emptyHint.innerHTML = `<div class="empty-dot"></div><div class="empty-title">还没有项目</div><div class="empty-sub">点击右上角 <b>+ 新建项目</b> 开始圈定区域</div>`;
  root.appendChild(emptyHint);

  // 状态条（鼠标经纬度）
  const statusBar = document.createElement('div');
  statusBar.dataset.view = 'home';
  statusBar.className = 'statusbar';
  statusBar.innerHTML = `
    <span id="mouseCoord">经度 — 纬度 —</span>
    <span class="sep">|</span>
    <span>比例尺 1 : <span id="scale">-</span></span>
  `;
  root.appendChild(statusBar);

  // 绑定事件
  topBar.querySelector('#btnNew').addEventListener('click', () => navigate('#/new'));

  // 鼠标坐标
  const onMouseMove = (movement) => {
    const p = viewer.camera.pickEllipsoid(movement.endPosition, viewer.scene.globe.ellipsoid);
    if (p) {
      const carto = Cesium.Cartographic.fromCartesian(p);
      document.getElementById('mouseCoord').textContent =
        `经度 ${Cesium.Math.toDegrees(carto.longitude).toFixed(4)}  纬度 ${Cesium.Math.toDegrees(carto.latitude).toFixed(4)}`;
    }
  };
  const moveHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  moveHandler.setInputAction(onMouseMove, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  // 地图区域绘制
  const outlineEntity = viewer.entities.add({
    name: '项目区域轮廓',
    polyline: {
      positions: new Cesium.CallbackProperty(() => {
        // 由 refreshMapOutlines 更新
        return outlineEntity._positions || [];
      }, false),
      width: 2,
      material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.9),
      clampToGround: true,
    },
  });
  outlineEntity._positions = [];

  let projects = [];
  let filteredProjects = [];

  const refreshMapOutlines = () => {
    const all = [];
    for (const p of projects) {
      if (!p.region || p.region.length < 3) continue;
      for (const [x, y] of p.region) {
        all.push(Cesium.Cartesian3.fromDegrees(x, y));
      }
      all.push(Cesium.Cartesian3.fromDegrees(p.region[0][0], p.region[0][1]));
    }
    outlineEntity._positions = all;
  };

  const render = () => {
    const listEl = document.getElementById('projectList');
    const keyword = document.getElementById('search').value.trim().toLowerCase();
    filteredProjects = projects.filter(p => !keyword || (p.name || '').toLowerCase().includes(keyword));
    emptyHint.classList.toggle('hidden', filteredProjects.length > 0);

    // 同时显示状态条
    const sideBottom = document.getElementById('sideBottom');
    const running = projects.filter(p => p.status === 'downloading' || p.status === 'queued').length;
    sideBottom.textContent = running > 0 ? `${running} 个项目在运行中` : `共 ${projects.length} 个项目`;

    listEl.innerHTML = filteredProjects.map(renderCard).join('');

    // 绑定卡片点击
    listEl.querySelectorAll('.project-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const id = card.dataset.id;
        const p = projects.find(pp => pp.id === id);
        if (!p) return;
        if (e.target.closest('.del-btn')) {
          deleteProject(p);
          return;
        }
        if (p.status === 'ready') {
          navigate(`#/project/${p.id}`);
        } else if (p.status === 'failed' || p.status === 'cancelled') {
          toast(`项目状态：${statusText(p.status)}`, 'warn');
        } else {
          flyToBBox(p.bbox);
        }
      });
    });

    refreshMapOutlines();
  };

  const renderCard = (p) => {
    const statusChip = renderStatusChip(p.status);
    const stats = `dem ${p.params?.demLevel ?? '-'} · ${fmtSqKm(p.areaSqKm)}`;
    const thumb = p.thumbnail
      ? `<img class="card-thumb" src="${p.thumbnail}" alt=""/>`
      : `<div class="card-thumb card-thumb-fallback"><span>区域</span></div>`;
    const time = fmtDate(p.createdAt);
    const progress = p.status === 'downloading' || p.status === 'queued'
      ? `<div class="progress-bar"><div class="progress-fill" style="width:${(p.progress || 0) * 100}%"></div></div>`
      : '';
    const demoTag = p.demo ? '<div class="demo-tag">演示</div>' : '';
    return `
      <div class="project-card" data-id="${p.id}">
        ${demoTag}
        ${thumb}
        <div class="card-body">
          <div class="card-title-row">
            <div class="card-title">${escapeHtml(p.name || '未命名项目')}</div>
            ${statusChip}
          </div>
          <div class="card-meta">${stats}</div>
          ${progress}
          <div class="card-time">${time}</div>
        </div>
        <button class="del-btn" title="删除">×</button>
      </div>
    `;
  };

  const deleteProject = async (p) => {
    const ok = await confirmDialog(
      '删除项目',
      `<div>确认删除 <b>${escapeHtml(p.name)}</b> ？</div><div style="margin-top:6px">删除后将同时移除项目数据与缩略图，不可恢复。</div>`,
      '删除', '取消'
    );
    if (!ok) return;
    await deleteProjectAsync(p.id);
    projects = await getProjects();
    toast('已删除', 'success');
    render();
  };

  document.getElementById('search').addEventListener('input', render);

  // 数据初始化
  try {
    projects = await getProjects();
  } catch (e) {
    projects = [];
    toast(e.code === 'UNAUTHORIZED'
      ? '需要访问令牌：请在 URL 后添加 ?token=...'
      : `加载项目失败：${e.message}`, 'error', 4000);
  }
  render();

  return {
    dispose() {
      moveHandler.destroy();
      outlineEntity._positions = [];
      // 保留实体（viewer 在 route 切换时统一 clear）
    },
  };
}

function statusText(s) {
  return { queued: '排队中', downloading: '下载中', ready: '就绪', failed: '失败', cancelled: '已取消' }[s] || s;
}

function renderStatusChip(s) {
  const map = {
    queued: { cls: 'queued', txt: '排队中' },
    downloading: { cls: 'running', txt: '下载中' },
    ready: { cls: 'ready', txt: '就绪' },
    failed: { cls: 'failed', txt: '失败' },
    cancelled: { cls: 'cancel', txt: '已取消' },
  };
  const c = map[s] || map.ready;
  return `<span class="status-chip ${c.cls}">${c.txt}</span>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
