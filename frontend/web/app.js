'use strict';

// GeoForge TIN 可视化测试台：交互布点/约束，调用服务端 /api/tin/triangulate，渲染三角网。

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const coordsEl = document.getElementById('coords');
const statusEl = document.getElementById('status');
const statsEl = document.getElementById('stats');
const warningsEl = document.getElementById('warnings');

const HIT_PX = 8;      // 命中已有点的屏幕像素半径
const DRAG_PX = 4;     // 超过视为平移而非点击

const state = {
  points: [],        // [{x, y}]
  breaklines: [],    // [{indices, closed:false, attribute:0}]
  holes: [],         // [{indices, closed:true}]
  outerLoop: null,   // {indices, closed:true}
  draft: null,       // {kind:'breakline'|'outer'|'hole', indices:[]}
  mode: 'points',
  result: null,      // 服务端响应
  view: { scale: 10, cx: 50, cy: 50 }, // 像素/数据单位 + 数据中心
};

// ---------- 视图变换 ----------
let dpr = 1, viewW = 0, viewH = 0;

function resize() {
  dpr = window.devicePixelRatio || 1;
  const r = canvas.parentElement.getBoundingClientRect();
  viewW = r.width; viewH = r.height;
  canvas.width = Math.round(viewW * dpr);
  canvas.height = Math.round(viewH * dpr);
  draw();
}

function toScreen(p) {
  return {
    x: viewW / 2 + (p.x - state.view.cx) * state.view.scale,
    y: viewH / 2 - (p.y - state.view.cy) * state.view.scale,
  };
}

function toData(s) {
  return {
    x: (s.x - viewW / 2) / state.view.scale + state.view.cx,
    y: -(s.y - viewH / 2) / state.view.scale + state.view.cy,
  };
}

function fitView() {
  if (!state.points.length) {
    state.view = { scale: 10, cx: 50, cy: 50 };
    return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of state.points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const w = Math.max(maxX - minX, 1e-6), h = Math.max(maxY - minY, 1e-6);
  state.view.scale = Math.min(viewW / w, viewH / h) * 0.85;
  state.view.cx = (minX + maxX) / 2;
  state.view.cy = (minY + maxY) / 2;
}

// ---------- 数据操作 ----------
function nearestPoint(s) {
  let best = -1, bestD = HIT_PX;
  state.points.forEach((p, i) => {
    const sp = toScreen(p);
    const d = Math.hypot(sp.x - s.x, sp.y - s.y);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

// 折线类模式：点附近点击复用该点，否则新建点并挂入草稿折线。
function appendDraft(kind, s) {
  if (!state.draft || state.draft.kind !== kind) state.draft = { kind, indices: [] };
  let idx = nearestPoint(s);
  if (idx < 0) {
    const d = toData(s);
    state.points.push({ x: d.x, y: d.y });
    idx = state.points.length - 1;
  }
  const di = state.draft.indices;
  if (di[di.length - 1] !== idx) di.push(idx);
}

function finishDraft() {
  const d = state.draft;
  state.draft = null;
  if (!d || d.indices.length < 2) return;
  if (d.kind === 'breakline') {
    state.breaklines.push({ indices: d.indices, closed: false, attribute: 0 });
  } else if (d.kind === 'outer') {
    if (d.indices.length >= 3) state.outerLoop = { indices: d.indices, closed: true };
  } else if (d.kind === 'hole') {
    if (d.indices.length >= 3) state.holes.push({ indices: d.indices, closed: true });
  }
}

function removePoint(idx) {
  state.points.splice(idx, 1);
  const fix = pl => {
    pl.indices = pl.indices.filter(i => i !== idx).map(i => (i > idx ? i - 1 : i));
    return pl;
  };
  state.breaklines = state.breaklines.map(fix).filter(pl => pl.indices.length >= 2);
  state.holes = state.holes.map(fix).filter(pl => pl.indices.length >= 3);
  if (state.outerLoop) {
    fix(state.outerLoop);
    if (state.outerLoop.indices.length < 3) state.outerLoop = null;
  }
  if (state.draft) {
    fix(state.draft);
    if (!state.draft.indices.length) state.draft = null;
  }
  state.result = null;
}

// ---------- 构网请求 ----------
async function triangulate() {
  const body = {
    points: state.points.map(p => [p.x, p.y]),
    breaklines: state.breaklines,
    holes: state.holes,
    options: {
      minSpacingMeters: parseFloat(document.getElementById('opt-min-spacing').value) || 1e-3,
      normalizeCoordinates: document.getElementById('opt-normalize').checked,
      clipOutsideOuterLoop: document.getElementById('opt-clip').checked,
    },
  };
  if (state.outerLoop) body.outerLoop = state.outerLoop;

  setStatus('构网中…');
  try {
    const resp = await fetch('/api/tin/triangulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    state.result = data;
    setStatus(`构网完成：${data.topology.faceCount} 个三角形`);
    renderStats(data);
  } catch (e) {
    state.result = null;
    setStatus(`失败：${e.message}`, true);
  }
  draw();
}

function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.className = 'status' + (isError ? ' error' : '');
}

function renderStats(data) {
  const t = data.topology, q = data.quality, c = data.constraints;
  const rows = [
    ['顶点数', t.vertexCount],
    ['边数', t.edgeCount],
    ['三角形数', t.faceCount],
    ['边界环数', t.boundaryRingCount],
    ['约束边数', t.constrainedEdgeCount],
    ['欧拉示性数', t.eulerCharacteristic],
    ['最小角 (°)', q.minAngleDeg.toFixed(2)],
    ['最长边 (m)', q.maxEdgeMeters.toFixed(3)],
    ['约束段', `${c.recoveredSegmentCount}/${c.segmentCount} 恢复`],
    ['跳过/失败', `${c.skippedSegmentCount}/${c.failedSegmentCount}`],
  ];
  statsEl.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  warningsEl.innerHTML = (data.warnings || []).map(w => `<li>${w}</li>`).join('');
}

// ---------- 渲染 ----------
const COLORS = {
  breakline: '#e8930c', outer: '#3fb950', hole: '#b083f0',
  point: '#4f9cf9', draft: '#e8b45a', meshEdge: '#3a4652',
  triFill: 'rgba(79,156,249,0.08)', constrained: '#f85149',
};

function drawPolyline(indices, color, closed, width = 2) {
  if (indices.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  indices.forEach((vi, k) => {
    const sp = toScreen(state.points[vi]);
    k ? ctx.lineTo(sp.x, sp.y) : ctx.moveTo(sp.x, sp.y);
  });
  if (closed) ctx.closePath();
  ctx.stroke();
}

function drawGrid() {
  const s = state.view.scale;
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
  const step = steps.find(v => v * s >= 40) || 1000;
  const tl = toData({ x: 0, y: 0 }), br = toData({ x: viewW, y: viewH });

  ctx.lineWidth = 1;
  for (let x = Math.floor(tl.x / step) * step; x <= br.x; x += step) {
    const sx = toScreen({ x, y: 0 }).x;
    ctx.strokeStyle = Math.abs(x) < 1e-9 ? '#3a4652' : '#20282f';
    ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, viewH); ctx.stroke();
  }
  for (let y = Math.floor(br.y / step) * step; y <= tl.y; y += step) {
    const sy = toScreen({ x: 0, y }).y;
    ctx.strokeStyle = Math.abs(y) < 1e-9 ? '#3a4652' : '#20282f';
    ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(viewW, sy); ctx.stroke();
  }
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  drawGrid();

  const r = state.result;
  if (r) {
    ctx.fillStyle = COLORS.triFill;
    ctx.strokeStyle = COLORS.meshEdge;
    ctx.lineWidth = 1;
    for (const [a, b, c] of r.triangles) {
      const pa = toScreen({ x: r.vertices[a][0], y: r.vertices[a][1] });
      const pb = toScreen({ x: r.vertices[b][0], y: r.vertices[b][1] });
      const pc = toScreen({ x: r.vertices[c][0], y: r.vertices[c][1] });
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.lineTo(pc.x, pc.y);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.strokeStyle = COLORS.constrained;
    ctx.lineWidth = 2;
    for (const [a, b] of r.constrainedEdges) {
      const pa = toScreen({ x: r.vertices[a][0], y: r.vertices[a][1] });
      const pb = toScreen({ x: r.vertices[b][0], y: r.vertices[b][1] });
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
    }
  }

  for (const pl of state.breaklines) drawPolyline(pl.indices, COLORS.breakline, pl.closed);
  for (const pl of state.holes) drawPolyline(pl.indices, COLORS.hole, true);
  if (state.outerLoop) drawPolyline(state.outerLoop.indices, COLORS.outer, true, 2.5);

  if (state.draft && state.draft.indices.length) {
    const color = COLORS[state.draft.kind] || COLORS.draft;
    drawPolyline(state.draft.indices, color, false, 2);
    if (state.mouse) { // 橡皮筋
      const last = toScreen(state.points[state.draft.indices[state.draft.indices.length - 1]]);
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(state.mouse.x, state.mouse.y); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  state.points.forEach((p, i) => {
    const sp = toScreen(p);
    ctx.fillStyle = COLORS.point;
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 3, 0, Math.PI * 2); ctx.fill();
    if (state.draft && state.draft.indices.includes(i)) {
      ctx.strokeStyle = COLORS.draft; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2); ctx.stroke();
    }
  });
}

// ---------- 交互 ----------
let drag = null;

canvas.addEventListener('mousedown', e => {
  if (e.button === 2) return; // 右键用于结束草稿
  drag = { x: e.offsetX, y: e.offsetY, moved: false };
});

canvas.addEventListener('mousemove', e => {
  const s = { x: e.offsetX, y: e.offsetY };
  state.mouse = s;
  const d = toData(s);
  coordsEl.textContent = `x=${d.x.toFixed(3)}  y=${d.y.toFixed(3)}`;
  if (drag) {
    const dx = s.x - drag.x, dy = s.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > DRAG_PX) drag.moved = true;
    if (drag.moved) {
      state.view.cx -= dx / state.view.scale;
      state.view.cy += dy / state.view.scale;
      drag.x = s.x; drag.y = s.y;
    }
  }
  draw();
});

canvas.addEventListener('mouseup', e => {
  if (!drag) return;
  const wasClick = !drag.moved;
  drag = null;
  if (!wasClick) { draw(); return; }

  const s = { x: e.offsetX, y: e.offsetY };
  if (state.mode === 'points') {
    const d = toData(s);
    state.points.push({ x: d.x, y: d.y });
    state.result = null;
  } else if (state.mode === 'delete') {
    const idx = nearestPoint(s);
    if (idx >= 0) removePoint(idx);
  } else {
    appendDraft(state.mode, s);
    state.result = null;
  }
  draw();
});

canvas.addEventListener('dblclick', () => { finishDraft(); draw(); });
canvas.addEventListener('contextmenu', e => { e.preventDefault(); finishDraft(); draw(); });
canvas.addEventListener('mouseleave', () => { state.mouse = null; draw(); });

canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const s = { x: e.offsetX, y: e.offsetY };
  const before = toData(s);
  state.view.scale *= Math.pow(1.0015, -e.deltaY);
  state.view.scale = Math.min(Math.max(state.view.scale, 0.01), 1e5);
  state.view.cx = before.x - (s.x - viewW / 2) / state.view.scale;
  state.view.cy = before.y + (s.y - viewH / 2) / state.view.scale;
  draw();
}, { passive: false });

document.addEventListener('keydown', e => {
  if (e.key === 'Enter') { finishDraft(); draw(); }
  else if (e.key === 'Escape') { state.draft = null; draw(); }
});

// ---------- 工具栏 ----------
document.querySelectorAll('[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => {
    finishDraft();
    state.mode = btn.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b === btn));
    draw();
  });
});

document.getElementById('btn-triangulate').addEventListener('click', () => { finishDraft(); triangulate(); });
document.getElementById('btn-fit').addEventListener('click', () => { fitView(); draw(); });
document.getElementById('btn-clear-result').addEventListener('click', () => {
  state.result = null; statsEl.innerHTML = ''; warningsEl.innerHTML = ''; setStatus(''); draw();
});
document.getElementById('btn-clear-all').addEventListener('click', () => {
  Object.assign(state, { points: [], breaklines: [], holes: [], outerLoop: null, draft: null, result: null });
  statsEl.innerHTML = ''; warningsEl.innerHTML = ''; setStatus(''); draw();
});

// ---------- 示例 ----------
function gridPoints(n = 11, step = 10) { // 11×11，索引 = row*11 + col，点 = (col*10, row*10)
  const pts = [];
  for (let r = 0; r < n; ++r)
    for (let c = 0; c < n; ++c) pts.push({ x: c * step, y: r * step });
  return pts;
}

const EXAMPLES = {
  grid: () => ({ points: gridPoints(), breaklines: [], holes: [], outerLoop: null }),
  breakline: () => ({
    points: gridPoints(),
    breaklines: [{ indices: [55, 57, 79, 83, 41, 45], closed: false, attribute: 0 }],
    holes: [], outerLoop: null,
  }),
  hole: () => ({
    points: gridPoints(),
    breaklines: [],
    holes: [{ indices: [36, 40, 84, 80], closed: true }],
    outerLoop: { indices: [0, 10, 120, 110], closed: true },
  }),
};

document.querySelectorAll('[data-example]').forEach(btn => {
  btn.addEventListener('click', () => {
    const ex = EXAMPLES[btn.dataset.example]();
    Object.assign(state, { ...ex, draft: null, result: null });
    fitView();
    triangulate();
  });
});

window.addEventListener('resize', resize);
resize();
setStatus('就绪：点击画布布点，或载入示例');
