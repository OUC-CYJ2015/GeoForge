// sandbox.js —— 三维电子沙盘（MVP：占位拉伸地块 + 边界 + 网格 + 光照）

import * as Cesium from 'cesium';
import { getProject, saveProjectThumbnail, authHeaders } from '../api.js';
import { getViewer, morphTo3D, morphTo2D, clearProjectEntities, flyToBBox, setGridLayerVisible } from '../viewer.js';
import { toast, fmtSqKm, fmtDate } from '../ui.js';
import { navigate } from '../main.js';

let _projectId = null;
let _entities = [];
let _cleanupFns = [];
let _origTerrainProvider = null; // 保存默认地形以便 dispose 恢复

async function tryLoadTerrain(viewer, project) {
  if (project.status !== 'ready' || !project.terrainUrl) return;
  try {
    const url = project.terrainUrl.endsWith('/')
      ? project.terrainUrl : `${project.terrainUrl}/`;
    // Cesium 1.127：必须用 fromUrl 异步工厂（构造器方式已不再初始化）。
    // requestMetadata:false —— 瓦片内含 metadata 扩展，但我们不声明 metadata 可用性，
    // 默认 true 会走 metadata 分支并访问未定义的 availabilityTilesLoaded 而报错。
    const resource = new Cesium.Resource({ url, headers: authHeaders() });
    const provider = await Cesium.CesiumTerrainProvider.fromUrl(resource, {
      requestMetadata: false,
    });
    _origTerrainProvider = viewer.scene.globe.terrainProvider;
    viewer.scene.globe.terrainProvider = provider;
    viewer.terrainProvider = provider;
    // 真实地形已就绪：隐藏占位拉伸块，只保留边界线
    viewer.entities.values.forEach((ent) => {
      if (ent.name === '沙盘地块' || ent.name === '沙盘顶部') ent.show = false;
    });
  } catch (e) {
    console.warn('CesiumTerrainProvider 加载失败（降级为占位块）：', e.message);
  }
}

export async function mountSandbox(id) {
  const viewer = getViewer();
  _projectId = id;

  // 读项目
  let project;
  try {
    project = await getProject(id);
  } catch { project = null; }
  if (!project) { toast('项目不存在', 'error'); navigate('#/'); return null; }

  // 瞬时切到 3D：带时长动画会在随后的 flyToBBox 之后完成并重置相机，导致视角停在整球
  morphTo3D(0);
  clearProjectEntities();

  // 清理旧 UI
  const root = document.getElementById('uiRoot');
  root.querySelectorAll('[data-view="sandbox"]').forEach(n => n.remove());
  _cleanupFns.forEach(f => { try { f(); } catch {} });
  _cleanupFns = [];

  // ---- 顶栏 ----
  const terrainTag = renderTerrainTag(project);
  const topBar = document.createElement('div');
  topBar.dataset.view = 'sandbox';
  topBar.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <button class="btn-back" id="btnBack">← 返回</button>
        <span class="brand-sep">/</span>
        <span class="brand-name">${escapeHtml(project.name || '未命名项目')}</span>
        ${terrainTag}
      </div>
    </div>
  `;
  root.appendChild(topBar);

  // ---- 左侧项目信息卡 + 工具 ----
  const toolPanel = document.createElement('div');
  toolPanel.className = 'side sandbox-panel';
  const artifactsReady = project.status === 'ready' && project.terrainMeshUrl;
  toolPanel.innerHTML = `
    <div class="side-inner">
      <div class="side-head"><span class="side-title">项目信息</span></div>
      <div class="info-grid">
        <div class="info-row"><span>面积</span><span class="val">${fmtSqKm(project.areaSqKm)}</span></div>
        <div class="info-row"><span>地形层级</span><span class="val">${project.params?.demLevel ?? '-'}</span></div>
        <div class="info-row"><span>影像层级</span><span class="val">${project.params?.includeImagery ? project.params.imageLevel : '未下载'}</span></div>
        <div class="info-row"><span>瓦片</span><span class="val">${(project.tiles?.terrain ?? '-')} / ${(project.tiles?.imagery ?? '-')}</span></div>
        <div class="info-row"><span>创建时间</span><span class="val val-sm">${fmtDate(project.createdAt)}</span></div>
        ${artifactsReady ? `<div class="info-row"><span>网格包</span><span class="val">已就绪（${escapeHtml((project.terrainMeshUrl.split('/').pop() || '').split('?')[0])}）</span></div>` : ''}
      </div>

      <div class="side-side-sub">显示</div>
      <label class="form-row row-check"><span>区域边界</span><input type="checkbox" id="toggleOutline" checked /></label>
      <label class="form-row row-check"><span>网格</span><input type="checkbox" id="toggleGrid" /></label>
      <label class="form-row row-check"><span>光照</span><input type="checkbox" id="toggleLight" checked /></label>
      <label class="form-row row-check"><span>坐标轴</span><input type="checkbox" id="toggleAxes" /></label>

      <div class="side-side-sub">操作</div>
      <button class="btn-tool" id="btnReset">复位视角</button>
      <button class="btn-tool" id="btnScreenshot">保存截图</button>
      <button class="btn-tool" id="btn2d">切换至二维</button>
      <button class="btn-tool" id="btn3d" disabled>当前为三维</button>
    </div>
  `;
  root.appendChild(toolPanel);

  // ---- 状态栏 ----
  const statusBar = document.createElement('div');
  statusBar.className = 'statusbar';
  statusBar.innerHTML = `
    <span id="mouseCoord">经度 — 纬度 —</span>
    <span class="sep">|</span>
    <span>相机高度 <span id="cameraH">—</span></span>
    <span class="sep">|</span>
    <span>FPS <span id="fps">-</span></span>
  `;
  root.appendChild(statusBar);

  // ---- 绘制区域：拉伸地块 + 边界 ----
  const ring = project.region || [];
  if (ring.length >= 3) {
    // 拉伸地块（polygon + extrudedHeight）
    const polygon = viewer.entities.add({
      name: '沙盘地块',
      polygon: new Cesium.PolygonGraphics({
        hierarchy: new Cesium.PolygonHierarchy(
          ring.map(([x, y]) => Cesium.Cartesian3.fromDegrees(x, y))
        ),
        material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.12),
        height: 0,
        extrudedHeight: 300,
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.6),
        closeTop: true,
        closeBottom: false,
        perPositionHeight: false,
      }),
    });
    _entities.push(polygon);

    // 顶部表面（稍微抬一点，强化边界）
    const topSurface = viewer.entities.add({
      name: '沙盘顶部',
      polygon: new Cesium.PolygonGraphics({
        hierarchy: new Cesium.PolygonHierarchy(
          ring.map(([x, y]) => Cesium.Cartesian3.fromDegrees(x, y))
        ),
        material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.04),
        height: 300,
        outline: false,
      }),
    });
    _entities.push(topSurface);

    // 边界线（沿地面）
    const outline = viewer.entities.add({
      name: '区域边界',
      polyline: new Cesium.PolylineGraphics({
        positions: ring.map(([x, y]) => Cesium.Cartesian3.fromDegrees(x, y)),
        width: 3,
        material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.95),
        clampToGround: true,
      }),
    });
    _entities.push(outline);

    // 飞到 bbox（3D）
    flyToBBox(project.bbox, { duration: 1.0 });
  }

  // 尝试加载离线 quantized-mesh 地形（项目 ready 时有效）
  try { await tryLoadTerrain(viewer, project); } catch {}

  // 光照默认开
  viewer.scene.globe.enableLighting = true;
  // 网格默认关
  setGridLayerVisible(false);

  // ---- 事件 ----
  const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);

  // 鼠标坐标 + 相机高度（10 Hz 节流）
  let lastEmit = 0;
  handler.setInputAction((movement) => {
    const now = Date.now();
    if (now - lastEmit < 100) return;
    lastEmit = now;
    const pos = viewer.camera.pickEllipsoid(movement.endPosition, viewer.scene.globe.ellipsoid);
    if (pos) {
      const c = Cesium.Cartographic.fromCartesian(pos);
      document.getElementById('mouseCoord').textContent =
        `经度 ${Cesium.Math.toDegrees(c.longitude).toFixed(4)}  纬度 ${Cesium.Math.toDegrees(c.latitude).toFixed(4)}`;
    }
    const h = viewer.camera.positionCartographic.height;
    if (isFinite(h)) document.getElementById('cameraH').textContent = formatElevation(h);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  _cleanupFns.push(() => { try { handler.destroy(); } catch {} });

  // FPS
  let frames = 0, lastFpsTime = Date.now();
  const fpsListener = viewer.scene.preRender.addEventListener(() => {
    frames++;
    const now = Date.now();
    if (now - lastFpsTime >= 1000) {
      document.getElementById('fps').textContent = frames;
      frames = 0; lastFpsTime = now;
    }
  });
  _cleanupFns.push(() => fpsListener());

  // 显示层开关
  document.getElementById('toggleOutline').addEventListener('change', (e) => {
    _entities.forEach(ent => {
      if (ent.name === '区域边界') ent.show = e.target.checked;
    });
  });
  document.getElementById('toggleGrid').addEventListener('change', (e) => {
    setGridLayerVisible(e.target.checked);
  });
  document.getElementById('toggleLight').addEventListener('change', (e) => {
    viewer.scene.globe.enableLighting = e.target.checked;
  });
  document.getElementById('toggleAxes').addEventListener('change', (e) => {
    viewer.scene.debugShowFramesPerSecond = false; // 不显示 Cesium 自带 FPS
    // 用 GridImagery 模拟坐标轴效果，省略细节
  });

  // 按钮
  document.getElementById('btnReset').addEventListener('click', () => flyToBBox(project.bbox, { duration: 1.0 }));
  document.getElementById('btnScreenshot').addEventListener('click', () => captureScreenshot());
  document.getElementById('btn2d').addEventListener('click', () => morphTo2D(0.6));
  document.getElementById('btn3d').addEventListener('click', () => morphTo3D(0.6));
  document.getElementById('btnBack').addEventListener('click', () => navigate('#/'));

  // 首次自动生成缩略图（如果没有）
  if (!project.thumbnail) {
    setTimeout(() => autoThumbnail(), 2400);
  }

  return {
    dispose() {
      _cleanupFns.forEach(f => { try { f(); } catch {} });
      _cleanupFns = [];
      _entities = [];
      clearProjectEntities();
      setGridLayerVisible(false);
      if (_origTerrainProvider !== null) {
        try { viewer.scene.globe.terrainProvider = _origTerrainProvider; } catch {}
        _origTerrainProvider = null;
      }
    },
  };
}

function formatElevation(h) {
  if (!isFinite(h)) return '—';
  if (h >= 1000) return `${(h / 1000).toFixed(2)} km`;
  return `${Math.round(h)} m`;
}

async function captureScreenshot() {
  const viewer = getViewer();
  viewer.scene.render();
  const canvas = viewer.scene.canvas;
  try {
    // 自动缩略图用 320×180；手动截图用原始分辨率
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `geoforge-${_projectId}-${Date.now()}.jpg`;
    link.click();
    toast('截图已保存到下载目录', 'success');
  } catch (e) {
    toast(`截图失败：${e.message}`, 'error');
  }
}

async function autoThumbnail() {
  const viewer = getViewer();
  viewer.scene.render();
  const canvas = viewer.scene.canvas;
  try {
    // 缩到 320×180
    const tmp = document.createElement('canvas');
    tmp.width = 320; tmp.height = 180;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
    const dataUrl = tmp.toDataURL('image/jpeg', 0.72);
    await saveProjectThumbnail(_projectId, dataUrl);
  } catch {}
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderTerrainTag(project) {
  if (!project) return '';
  const s = project.status;
  if (s === 'ready' && project.terrainMeshUrl) {
    return `<span class="status-chip ready" style="margin-left:8px">网格包就绪</span>`;
  }
  if (s === 'failed') {
    return `<span class="status-chip failed" style="margin-left:8px">网格下载失败</span>`;
  }
  if (s === 'cancelled') {
    return `<span class="status-chip cancel" style="margin-left:8px">已取消</span>`;
  }
  if (s === 'downloading' || s === 'queued') {
    return `<span class="status-chip running" style="margin-left:8px">网格下载中… ${Math.round((project.progress || 0) * 100)}%</span>`;
  }
  return '';
}
