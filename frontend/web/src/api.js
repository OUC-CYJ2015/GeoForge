// api.js —— 前端统一数据接口；Phase 2：fetch 真实后端
// 页面代码不动，内部已切换到 /api/v1/*。

const BASE = ''; // 生产同源；vite dev 可通过 proxy 转发

async function request(path, options = {}) {
  const init = {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  };
  const r = await fetch(`${BASE}${path}`, init);
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!r.ok || (data && data.ok === false)) {
    const err = data?.error?.message || `HTTP ${r.status}`;
    const e = new Error(err);
    e.status = r.status;
    e.code = data?.error?.code || 'HTTP_ERROR';
    throw e;
  }
  return data;
}

// 后端 ProjectMeta → 前端期望格式
function adaptProject(p) {
  if (!p) return null;
  return {
    ...p,
    // 前端 home.js 用 p.thumbnail 做 <img src>；后端返回 thumbnailUrl（相对路径）
    thumbnail: p.thumbnailUrl || null,
  };
}

// ---------- capabilities ----------
let _capsCache = null;
const DEFAULT_CAPS = {
  version: '0.1.0',
  terrainDemLevelRange: [1, 23],
  imageLevelRange: [1, 22],
  imagerySources: ['ArcGIS', 'OSM', '天地图（注）'],
  maxTiles: 4096,
  defaultBaseMap: 'ArcGIS World Imagery',
  defaultParams: {
    demLevel: 14, includeImagery: true, imageLevel: 16, mapSource: 'ArcGIS', threads: 4,
    mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
  },
  thumbnailMaxBytes: 2 * 1024 * 1024,
};

export async function getCapabilities() {
  if (_capsCache) return _capsCache;
  try {
    const data = await request('/api/v1/capabilities');
    _capsCache = { ...DEFAULT_CAPS, ...(data.capabilities || {}) };
  } catch {
    _capsCache = DEFAULT_CAPS;
  }
  return _capsCache;
}

// ---------- 项目 CRUD ----------
export async function getProjects() {
  const data = await request('/api/v1/projects');
  return (data.projects || []).map(adaptProject);
}

export async function getProject(id) {
  const data = await request(`/api/v1/projects/${id}`);
  return adaptProject(data.project);
}

export async function cancelProject(id) {
  await request(`/api/v1/projects/${id}/cancel`, { method: 'POST' });
  return { ok: true };
}

export async function deleteProjectAsync(id) {
  await request(`/api/v1/projects/${id}`, { method: 'DELETE' });
  return true;
}

export async function saveProjectThumbnail(id, dataUrl) {
  // 后端 PUT 接受 text/plain (dataURL 或 base64)
  await fetch(`${BASE}/api/v1/projects/${id}/thumbnail`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain' },
    body: dataUrl,
  });
}

// ---------- 创建 + 进度 ----------
export async function createProjectWithJob(payload, onUpdate) {
  const data = await request('/api/v1/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const id = data.project.id;

  // 立即推送一次初始状态
  if (onUpdate) {
    onUpdate({
      phase: data.project.phase || 'queued',
      progress: data.project.progress || 0,
      message: data.project.message || '排队中',
      status: data.project.status,
    });
  }

  let stopped = false;
  let timer = null;

  const poll = async () => {
    if (stopped) return;
    try {
      const d = await request(`/api/v1/projects/${id}`);
      const p = d.project;
      if (onUpdate) {
        onUpdate({
          phase: p.phase,
          progress: p.progress,
          message: p.message,
          status: p.status,
        });
      }
      if (['ready', 'failed', 'cancelled'].includes(p.status)) {
        stopped = true;
        return;
      }
    } catch {
      // 网络抖动，继续轮询
    }
    if (!stopped) timer = setTimeout(poll, 800);
  };
  timer = setTimeout(poll, 50);

  // 返回 **取消函数**（region.js 里 removeHandler() 直接调用）
  return async function cancel() {
    stopped = true;
    if (timer) clearTimeout(timer);
    try { await cancelProject(id); } catch {}
    if (onUpdate) {
      onUpdate({ phase: 'cancelled', progress: 0, message: '已取消', status: 'cancelled' });
    }
  };
}

// ---------- 兼容旧签名 ----------
export function setForceFail() { /* Phase 2 无 mock，保留空实现 */ }
export async function retryProject() { /* no-op */ return null; }
