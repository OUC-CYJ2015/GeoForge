// region.js —— 二维圈选、KML、参数、模拟下载进度

import * as Cesium from 'cesium';
import { createProjectWithJob, getCapabilities, setForceFail } from '../api.js';
import { getViewer, morphTo2D, zoomToBBox, clearProjectEntities, setGridLayerVisible } from '../viewer.js';
import { parseKmlXml, validateRing, estimateTerrainTileCount, estimateImageryTileCount } from '../geo.js';
import { toast, confirmDialog, openProgressPanel, fmtKm, fmtSqKm, fmtSize } from '../ui.js';
import { navigate } from '../main.js';

let _handlers = [];
let _draft = null; // 未闭合的点
let _polygonEntity = null;
let _boundingEntity = null;
let _ring = null; // closeRing 之后的闭合点集
let _validation = { valid: false, errors: [] };
let _mode = 'rect'; // 'rect' | 'poly' | 'kml'
let _rectStart = null; // 矩形起点 screen pos

export async function mountRegion() {
  const viewer = getViewer();
  morphTo2D(0.4);
  clearProjectEntities();
  setGridLayerVisible(false);

  // 清理上一次挂载
  const root = document.getElementById('uiRoot');
  const old = root.querySelector('[data-view="region"]');
  if (old) old.remove();
  cleanupHandlers();

  // ---- 顶栏 ----
  const topBar = document.createElement('div');
  topBar.dataset.view = 'region';
  topBar.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <button class="btn-back" id="btnBack">← 返回</button>
        <span class="brand-sep">/</span>
        <span class="brand-name">新建项目：圈定区域</span>
      </div>
      <div class="top-right">
        <button class="btn-tool" data-tool="rect">矩形</button>
        <button class="btn-tool" data-tool="poly">多边形</button>
        <button class="btn-tool" data-tool="kml">KML</button>
        <button class="btn-tool" data-tool="clear">清除</button>
      </div>
    </div>
  `;
  root.appendChild(topBar);

  // ---- 右侧面板 ----
  const panel = document.createElement('div');
  panel.className = 'side region-panel';
  panel.style.left = 'auto';
  panel.style.right = '0';
  panel.style.width = '400px';
  panel.innerHTML = `
    <div class="side-inner">
      <div class="side-head"><span class="side-title">区域信息</span></div>
      <div class="info-grid">
        <div class="info-row"><span>面积</span><span class="val" id="areaKm">—</span></div>
        <div class="info-row"><span>周长</span><span class="val" id="periKm">—</span></div>
        <div class="info-row"><span>顶点</span><span class="val" id="vertexCount">0</span></div>
        <div class="info-row"><span>bbox</span><span class="val val-sm" id="bboxVal">—</span></div>
      </div>
      <div class="validation-box hidden" id="validationBox">
        <div class="validation-title">区域校验</div>
        <ul class="validation-list" id="validationList"></ul>
      </div>

      <div class="side-side-sub">下载参数</div>

      <label class="form-row"><span>项目名称</span>
        <input class="form-input" id="nameInput" maxlength="40" placeholder="请输入项目名称" />
      </label>
      <label class="form-row"><span>地形层级</span>
        <input class="form-input num" id="demLevel" type="number" min="8" max="16" value="14" />
      </label>
      <label class="form-row"><span>下载影像</span>
        <input type="checkbox" id="includeImagery" checked />
      </label>
      <div id="imageryFields">
        <label class="form-row"><span>影像层级</span>
          <input class="form-input num" id="imageLevel" type="number" min="10" max="18" value="16" />
        </label>
        <label class="form-row"><span>影像源</span>
          <select class="form-input" id="mapSource">
            <option>ArcGIS</option><option>OSM</option><option>天地图（注）</option>
          </select>
        </label>
      </div>
      <label class="form-row"><span>线程数</span>
        <input class="form-input num" id="threads" type="number" min="1" max="16" value="4" />
      </label>

      <details class="form-details">
        <summary>高级构网参数</summary>
        <label class="form-row"><span>最大误差 (m)</span><input class="form-input num" id="meshErr" type="number" value="0" /></label>
        <label class="form-row"><span>最小角度 (°)</span><input class="form-input num" id="meshAng" type="number" value="15" /></label>
        <label class="form-row"><span>最大边长 (m)</span><input class="form-input num" id="meshEdge" type="number" value="30" /></label>
        <label class="form-row"><span>量化位数</span><input class="form-input num" id="meshBits" type="number" value="15" /></label>
      </details>

      <div class="tile-est" id="tileEst">
        <div>地形 <b id="tileTerrain">0</b> 张</div>
        <div>影像 <b id="tileImagery">0</b> 张</div>
        <div>预计 ≈ <b id="tileSize">0</b></div>
      </div>

      <button class="btn-primary btn-submit" id="btnSubmit" disabled>开始下载</button>
      <div class="foot-note">首期为演示数据，不下载真实地形</div>
    </div>
  `;
  root.appendChild(panel);

  // ---- 隐藏的 KML 文件输入 ----
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.kml';
  fileInput.style.display = 'none';
  root.appendChild(fileInput);

  // ---- 绘制实体 ----
  _polygonEntity = viewer.entities.add({
    name: '区域',
    polygon: new Cesium.PolygonGraphics({
      hierarchy: new Cesium.CallbackProperty(() => {
        if (!_ring || _ring.length < 3) return undefined;
        return new Cesium.PolygonHierarchy(cartesianFromRing(_ring));
      }, false),
      material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.18),
      height: 0,
      outline: false,
      closeTop: true,
      closeBottom: false,
      perPositionHeight: false,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
    }),
    polyline: new Cesium.PolylineGraphics({
      positions: new Cesium.CallbackProperty(() => {
        if (!_ring || _ring.length < 3) return [];
        return cartesianFromRing(_ring);
      }, false),
      width: 2.5,
      material: new Cesium.CallbackProperty(() => {
        return Cesium.Color.fromCssColorString(
          _validation.valid ? '#E9A23B' : '#F2555A'
        );
      }, false),
      clampToGround: true,
    }),
  });

  // ---- 事件处理 ----
  const handle = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  _handlers.push(handle);

  handle.setInputAction(movement => {
    if (_mode === 'clear' || _mode === 'kml') return;
    const pos = viewer.scene.pickPosition(movement.position);
    if (!Cesium.defined(pos)) return;
    const carto = Cesium.Cartographic.fromCartesian(pos);
    const p = [Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)];

    if (_mode === 'rect') {
      if (!_rectStart) {
        _rectStart = movement.position;
        toast('点击第二次完成矩形绘制', 'info', 1500);
      } else {
        const prevPos = viewer.scene.pickPosition(_rectStart);
        if (prevPos) {
          const prevCarto = Cesium.Cartographic.fromCartesian(prevPos);
          const x1 = Cesium.Math.toDegrees(prevCarto.longitude);
          const y1 = Cesium.Math.toDegrees(prevCarto.latitude);
          const x2 = p[0], y2 = p[1];
          const ring = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
          setRing(ring);
        }
        _rectStart = null;
      }
    } else if (_mode === 'poly') {
      if (!_draft) _draft = [];
      _draft.push(p);
      toast(`已布 ${_draft.length} 个顶点，双击 / 右键结束`, 'info', 1200);
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  handle.setInputAction(() => finishPolygonDraw(), Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  handle.setInputAction(() => {
    // 右键用于结束多边形绘制（非清除工具）
    if (_mode === 'poly') {
      finishPolygonDraw();
    }
  }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

  // 橡皮筋：在多边形模式下，鼠标移动显示虚线
  const draftLineEntity = viewer.entities.add({
    polyline: {
      positions: new Cesium.CallbackProperty(() => {
        if (_mode !== 'poly' || !_draft || _draft.length === 0) return [];
        const cart = cartesianFromRing(_draft);
        // 加一个橡皮筋端点（鼠标当前）
        if (_mousePos) cart.push(_mousePos);
        return cart;
      }, false),
      width: 1.2,
      material: Cesium.Color.fromCssColorString('#E9A23B').withAlpha(0.5),
    },
  });
  _handlers.push({ destroy: () => viewer.entities.remove(draftLineEntity) });

  let _mousePos = null;
  handle.setInputAction(movement => {
    const pos = viewer.scene.pickPosition(movement.endPosition);
    if (pos) _mousePos = pos;
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  // 键盘
  const onKey = (e) => {
    if (e.key === 'Escape') {
      _draft = null; _rectStart = null;
    } else if (e.key === 'Backspace' && _draft && _draft.length > 0) {
      _draft.pop();
    } else if (e.key === 'Enter') {
      finishPolygonDraw();
    }
  };
  document.addEventListener('keydown', onKey);
  _handlers.push({ destroy: () => document.removeEventListener('keydown', onKey) });

  // ---- 工具按钮 ----
  document.querySelectorAll('[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tool;
      if (t === 'clear') {
        _draft = null; _ring = null; _rectStart = null;
        updatePanel();
        toast('已清除区域', 'info', 1200);
        return;
      }
      if (t === 'kml') {
        fileInput.click();
        return;
      }
      setMode(t);
    });
  });

  fileInput.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.name.toLowerCase().endsWith('.kmz')) {
      toast('首期仅支持 .kml 文件，不支持 .kmz', 'warn');
      e.target.value = '';
      return;
    }
    try {
      const text = await f.text();
      const polys = parseKmlXml(text);
      if (polys.length === 0) { toast('KML 中未找到 Polygon 外环', 'error'); return; }
      if (polys.length === 1) {
        setRing(polys[0].ring);
        if (!document.getElementById('nameInput').value) {
          document.getElementById('nameInput').value = polys[0].name;
        }
        if (polys[0].hasInner) toast('已忽略内环（首期仅支持外环）', 'info', 2000);
      } else {
        const choice = await pickPolygon(polys);
        if (choice) {
          setRing(choice.ring);
          document.getElementById('nameInput').value = choice.name;
        }
      }
      zoomToBBox(boundingBoxOfRing(_ring));
      e.target.value = '';
    } catch (err) {
      toast(`KML 导入失败：${err.message}`, 'error');
    }
  });

  // 面板变化
  ['demLevel', 'imageLevel', 'includeImagery'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateTileEstimate);
  });
  document.getElementById('includeImagery').addEventListener('change', e => {
    document.getElementById('imageryFields').style.display = e.target.checked ? '' : 'none';
    updateTileEstimate();
  });

  // 提交
  document.getElementById('btnSubmit').addEventListener('click', async () => {
    if (!_validation.valid) { toast('区域校验未通过', 'warn'); return; }
    const name = document.getElementById('nameInput').value.trim() || '未命名项目';
    const params = {
      demLevel: parseInt(document.getElementById('demLevel').value, 10) || 14,
      includeImagery: document.getElementById('includeImagery').checked,
      imageLevel: parseInt(document.getElementById('imageLevel').value, 10) || 16,
      mapSource: document.getElementById('mapSource').value,
      threads: parseInt(document.getElementById('threads').value, 10) || 4,
      mesh: {
        maxErrorMeters: parseFloat(document.getElementById('meshErr').value) || 0,
        minAngleDeg: parseFloat(document.getElementById('meshAng').value) || 15,
        maxEdgeMeters: parseFloat(document.getElementById('meshEdge').value) || 30,
        quantizeBits: parseInt(document.getElementById('meshBits').value, 10) || 15,
      },
    };
    const ring = _ring.slice(0, -1); // 去掉闭合点再提交

    const progress = openProgressPanel();
    let currentPhase = '';

    let removeHandler;
    try {
      removeHandler = await createProjectWithJob({ name, region: ring, params }, (update) => {
        currentPhase = update.phase || currentPhase;
        renderProgressPanel(progress.box, name, update, currentPhase);
        if (update.phase === 'ready') {
          setTimeout(() => { progress.mask.remove(); navigate(`#/project/${progress._pid}`); }, 600);
        } else if (update.phase === 'cancelled') {
          setTimeout(() => progress.mask.remove(), 400);
        } else if (update.phase === 'failed') {
          setTimeout(() => progress.mask.remove(), 400);
        }
      });
    } catch (e) {
      progress.mask.remove();
      toast(e.code === 'UNAUTHORIZED'
        ? '需要访问令牌：请在 URL 后添加 ?token=...'
        : `创建项目失败：${e.message}`, 'error', 4000);
      return;
    }

    // 保存取消 / 清理
    progress.mask.addEventListener('click', (e) => {
      if (e.target.classList.contains('cancel-btn')) {
        removeHandler();
        toast('已取消下载', 'info');
        progress.mask.remove();
      }
    });

    const p = await fetchCurrentProject();
    progress._pid = p ? p.id : '';
  });

  document.getElementById('btnBack').addEventListener('click', () => navigate('#/'));

  // 初始化
  setMode(_mode);
  updatePanel();

  return {
    dispose() {
      cleanupHandlers();
      if (_polygonEntity) { try { viewer.entities.remove(_polygonEntity); } catch {} _polygonEntity = null; }
      _ring = null; _draft = null; _validation = { valid: false, errors: [] };
    },
  };
}

// ---------- 辅助 ----------

function cartesianFromRing(ring) {
  if (!ring) return [];
  return ring.map(([x, y]) => Cesium.Cartesian3.fromDegrees(x, y));
}

function finishPolygonDraw() {
  if (!_draft || _draft.length < 3) {
    toast('至少需要 3 个顶点', 'warn');
    _draft = null;
    return;
  }
  setRing([..._draft, _draft[0]]);
  _draft = null;
}

function setRing(ring) {
  _ring = ring.slice();
  _validation = validateRing(ring);
  updatePanel();
}

function setMode(m) {
  _mode = m;
  document.querySelectorAll('[data-tool]').forEach(btn => {
    const t = btn.dataset.tool;
    btn.classList.toggle('active', t === m);
    btn.disabled = t === 'clear';
  });
  if (m === 'rect') toast('点击两次确定矩形对角', 'info', 1800);
  if (m === 'poly') toast('单击落点，双击 / 右键结束；Esc 取消，Backspace 撤销', 'info', 2400);
}

function boundingBoxOfRing(ring) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function updatePanel() {
  const ring = _ring || [];
  const v = _validation;

  // 面积 / 周长 / bbox
  if (ring.length >= 4) {
    const bb = boundingBoxOfRing(ring);
    document.getElementById('areaKm').textContent = fmtSqKm(v.areaM2 / 1e6);
    let peri = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
      const R = 6371008.8;
      const p1 = y1 * Math.PI / 180, p2 = y2 * Math.PI / 180;
      const dL = (x2 - x1) * Math.PI / 180;
      const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dL / 2) ** 2;
      peri += 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    }
    document.getElementById('periKm').textContent = fmtKm(peri / 1000);
    document.getElementById('vertexCount').textContent = String(ring.length - 1);
    document.getElementById('bboxVal').textContent = `${bb[0].toFixed(3)}, ${bb[1].toFixed(3)} → ${bb[2].toFixed(3)}, ${bb[3].toFixed(3)}`;
  } else {
    document.getElementById('areaKm').textContent = '—';
    document.getElementById('periKm').textContent = '—';
    document.getElementById('vertexCount').textContent = String(ring.length - 1);
    document.getElementById('bboxVal').textContent = '—';
  }

  // 校验
  const box = document.getElementById('validationBox');
  const list = document.getElementById('validationList');
  const btn = document.getElementById('btnSubmit');
  if (ring.length >= 4 && v.errors.length > 0) {
    box.classList.remove('hidden');
    list.innerHTML = v.errors.map(e => `<li>• ${e}</li>`).join('');
    btn.disabled = true;
  } else {
    box.classList.add('hidden');
    btn.disabled = !(ring.length >= 4 && v.valid);
  }

  updateTileEstimate();
}

function updateTileEstimate() {
  const ring = _ring || [];
  if (ring.length < 4) return;
  const bb = boundingBoxOfRing(ring);
  const demLevel = parseInt(document.getElementById('demLevel').value, 10) || 14;
  const imageLevel = parseInt(document.getElementById('imageLevel').value, 10) || 16;
  const includeImagery = document.getElementById('includeImagery').checked;
  const tCount = estimateTerrainTileCount(bb, demLevel);
  const iCount = includeImagery ? estimateImageryTileCount(bb, imageLevel) : 0;

  document.getElementById('tileTerrain').textContent = tCount;
  document.getElementById('tileImagery').textContent = iCount;
  const bytes = tCount * 25 * 1024 + iCount * 15 * 1024;
  document.getElementById('tileSize').textContent = fmtSize(bytes);

  if (tCount > 4096 || iCount > 4096) {
    const btn = document.getElementById('btnSubmit');
    btn.disabled = true;
    toast('瓦片数超过 4096 上限，请缩小区域或降低层级', 'warn', 3000);
  }
}

function renderProgressPanel(box, name, update, currentPhase) {
  const p = update.progress || 0;
  const phaseLabels = {
    queued: '排队中', terrain: '下载地形瓦片', meshing: '构网',
    packing: '整理离线瓦片', imagery: '下载影像', ready: '完成',
    cancelled: '已取消', failed: '失败',
  };
  box.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px">
      <span style="font-size:16px;color:#E9A23B">●</span>
      <div style="font-size:15px;font-weight:600">正在下载：${escapeHtml(name)}</div>
    </div>
    <div style="display:flex;gap:14px;margin-bottom:16px;font-size:12px;color:#7C8B99">
      ${['queued','terrain','meshing','packing','imagery','ready'].map((k,idx) => {
        const order = ['queued','terrain','meshing','packing','imagery','ready'];
        const currentIdx = order.indexOf(update.phase);
        const cls = idx <= currentIdx ? 'current' : '';
        return `<span class="phase-step ${cls}">${phaseLabels[k]}</span>`;
      }).join('')}
    </div>
    <div style="height:6px;background:#141A22;border-radius:3px;overflow:hidden;margin-bottom:10px">
      <div style="height:100%;width:${Math.round(p*100)}%;background:#E9A23B;transition:width 120ms"></div>
    </div>
    <div style="display:flex;justify-content:space-between;font-size:13px;color:#D9E2EC;margin-bottom:16px">
      <span>${update.message || currentPhase}</span>
      <span>${Math.round(p * 100)}%</span>
    </div>
    <div style="background:#070B10;border:1px solid #22303D;border-radius:4px;padding:10px 12px;font-family:Consolas,monospace;font-size:12px;color:#7C8B99;height:80px;overflow-y:auto">
      <div>[${new Date().toLocaleTimeString()}] ${update.message || currentPhase}</div>
    </div>
    <div style="display:flex;justify-content:flex-end;margin-top:18px">
      ${update.phase !== 'ready' && update.phase !== 'failed' && update.phase !== 'cancelled'
        ? '<button class="cancel-btn" style="padding:6px 14px;border:1px solid #F2555A;color:#D9E2EC;background:#141A22;border-radius:4px;cursor:pointer">取消下载</button>'
        : '<button class="btn-primary" style="pointer-events:none;opacity:0.5">进行中</button>'}
    </div>
    <div style="font-size:12px;color:#7C8B99;margin-top:10px;text-align:center">首期为演示数据，不下载真实地形</div>
  `;
  box.querySelectorAll('.phase-step').forEach(() => {}); // no-op
}

async function fetchCurrentProject() {
  // 等待 store 更新
  await new Promise(r => setTimeout(r, 200));
  const { getProjects } = await import('../api.js');
  const list = await getProjects();
  return list.find(p => p.status === 'downloading' || p.status === 'queued' || p.status === 'ready');
}

function pickPolygon(polys) {
  return new Promise((resolve) => {
    const root = document.getElementById('uiRoot');
    const mask = document.createElement('div');
    Object.assign(mask.style, {
      position: 'absolute', inset: 0, zIndex: 9998,
      background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center',
    });
    const box = document.createElement('div');
    Object.assign(box.style, { width: '420px', background: '#0D131A', border: '1px solid #22303D', borderRadius: '6px', padding: '20px' });
    box.innerHTML = `
      <div style="font-size:14px;font-weight:600;margin-bottom:10px">KML 中包含多个区域</div>
      <div style="font-size:13px;color:#7C8B99;margin-bottom:14px">请选择要导入的区域：</div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${polys.map((p, i) => `<button data-i="${i}" style="text-align:left;padding:8px 12px;background:#141A22;border:1px solid #22303D;border-radius:4px;color:#D9E2EC;cursor:pointer">${escapeHtml(p.name)} (${p.ring.length} 点)</button>`).join('')}
      </div>
      <button data-cancel="1" style="margin-top:14px;padding:6px 14px;border:1px solid #22303D;background:transparent;color:#7C8B99;border-radius:4px;cursor:pointer">取消</button>
    `;
    box.addEventListener('click', (e) => {
      const target = e.target;
      if (target.dataset.cancel) { mask.remove(); resolve(null); return; }
      if (target.dataset.i !== undefined) { mask.remove(); resolve(polys[parseInt(target.dataset.i, 10)]); }
    });
    mask.appendChild(box);
    root.appendChild(mask);
  });
}

function cleanupHandlers() {
  _handlers.forEach(h => { try { h.destroy(); } catch {} });
  _handlers = [];
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
