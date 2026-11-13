// store.js —— 项目本地存储 + 订阅

import { closeRing, ringBBox, ringSphericalAreaM2, ringPerimeterM, validateRing } from './geo.js';

const KEY = 'geoforge.projects.v1';
const MAX_PROJECTS = 30;

function genId() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 6);
  return `p-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${suffix}`;
}

function defaultParams() {
  return {
    demLevel: 14,
    includeImagery: true,
    imageLevel: 16,
    mapSource: 'ArcGIS',
    threads: 4,
    mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
  };
}

function nowIso() { return new Date().toISOString(); }

function readAll() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && Array.isArray(obj.projects) ? obj.projects : null;
  } catch { return null; }
}

function writeAll(projects) {
  localStorage.setItem(KEY, JSON.stringify({ version: 1, projects }));
}

function computeDerived(p) {
  const ring = closeRing(p.region || []);
  const v = validateRing(ring);
  p.region = ring;
  p.bbox = v.valid ? ringBBox(ring) : (p.bbox || ringBBox(ring));
  p.areaSqKm = Math.round((ringSphericalAreaM2(ring) / 1e6) * 1000) / 1000;
  p.perimeterKm = Math.round((ringPerimeterM(ring) / 1000) * 100) / 100;
  return p;
}

// 订阅者列表（极简）
const subscribers = new Set();

export function subscribe(fn) {
  subscribers.add(fn);
  fn(listProjects()); // 立刻推一次
  return () => subscribers.delete(fn);
}

function emit() {
  const list = listProjects();
  for (const fn of subscribers) { try { fn(list); } catch {} }
}

// ---------- 公开 API ----------

export function listProjects() {
  let projects = readAll();
  if (!projects || projects.length === 0) {
    // 首次注入演示项目
    projects = seedDemoProjects();
    writeAll(projects);
  }
  return [...projects].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export function getProject(id) {
  return listProjects().find(p => p.id === id) || null;
}

export function createProject({ name, region, params }) {
  const ring = closeRing(region);
  if (ring.length < 4) throw { code: 'INVALID_REGION', message: '区域至少需要 3 个有效顶点' };
  const v = validateRing(ring);
  if (!v.valid) throw { code: 'INVALID_REGION', message: v.errors.join('；') };

  const projects = readAll() || [];
  if (projects.length >= MAX_PROJECTS) throw { code: 'STORE_FULL', message: `项目数已达上限 ${MAX_PROJECTS}，请先删除旧项目` };

  const p = computeDerived({
    id: genId(),
    name: (name || '未命名项目').trim() || '未命名项目',
    region: ring,
    params: Object.assign(defaultParams(), params || {}),
    status: 'queued',
    phase: 'queued',
    progress: 0,
    message: '排队中',
    tiles: { terrain: 0, imagery: 0, packed: 0 },
    thumbnail: null,
    demo: false,
    error: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });

  projects.push(p);
  writeAll(projects);
  emit();
  return p;
}

export function updateProject(id, patch) {
  const projects = readAll() || [];
  const i = projects.findIndex(p => p.id === id);
  if (i < 0) return null;
  projects[i] = Object.assign({}, projects[i], patch, { updatedAt: nowIso() });
  if (patch.region) computeDerived(projects[i]);
  writeAll(projects);
  emit();
  return projects[i];
}

export function deleteProject(id) {
  const projects = readAll() || [];
  const next = projects.filter(p => p.id !== id);
  if (next.length !== projects.length) {
    writeAll(next);
    emit();
    return true;
  }
  return false;
}

export function saveThumbnail(id, dataUrl) {
  const p = updateProject(id, { thumbnail: dataUrl });
  return p;
}

// 演示项目
function seedDemoProjects() {
  // 北京（约 1620 km² 的矩形）
  const bj = computeDerived({
    id: genId(),
    name: '北京 示范区',
    region: [[116.10, 39.90], [116.50, 39.90], [116.50, 40.20], [116.10, 40.20]],
    params: defaultParams(),
    status: 'ready', phase: 'ready', progress: 1, message: '演示项目',
    tiles: { terrain: 4, imagery: 6, packed: 22 },
    thumbnail: null,
    demo: true,
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-01T08:00:00Z',
  });
  // 上海
  const sh = computeDerived({
    id: genId(),
    name: '上海 示范区',
    region: [[121.20, 31.00], [121.70, 31.00], [121.70, 31.30], [121.20, 31.30]],
    params: defaultParams(),
    status: 'ready', phase: 'ready', progress: 1, message: '演示项目',
    tiles: { terrain: 4, imagery: 5, packed: 18 },
    thumbnail: null,
    demo: true,
    createdAt: '2026-11-02T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
  });
  return [bj, sh];
}
