// api.js —— 前端统一数据接口；Phase 3：真实后端 + SSE 进度 + 访问令牌
// 页面代码不动，内部已切换到 /api/v1/*。

const BASE = ''; // 生产同源；vite dev 可通过 proxy 转发

// ---------- 访问令牌 ----------
// 优先从 ?token=... 读取并持久化到 localStorage，后续请求自动携带。
function readToken() {
  try {
    const url = new URL(window.location.href);
    const fromQuery = url.searchParams.get('token');
    if (fromQuery) {
      localStorage.setItem('geoforge.token', fromQuery);
      url.searchParams.delete('token');
      window.history.replaceState(null, '', url.toString());
      return fromQuery;
    }
    return localStorage.getItem('geoforge.token') || '';
  } catch {
    return '';
  }
}

let _token = readToken();

export function getAuthToken() { return _token; }

export function authHeaders() {
  return _token ? { Authorization: `Bearer ${_token}` } : {};
}

function withToken(url) {
  if (!url || !_token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(_token)}`;
}

function promptForToken() {
  if (typeof window === 'undefined' || !window.prompt) return false;
  const v = window.prompt('该服务需要访问令牌，请输入：');
  if (!v || !v.trim()) return false;
  _token = v.trim();
  try { localStorage.setItem('geoforge.token', _token); } catch {}
  return true;
}

async function request(path, options = {}, allowAuthRetry = true) {
  const init = {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...(options.headers || {}),
    },
  };
  const r = await fetch(`${BASE}${path}`, init);
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }

  if (r.status === 401) {
    if (allowAuthRetry && promptForToken()) return request(path, options, false);
    const e = new Error('需要访问令牌');
    e.status = 401;
    e.code = 'UNAUTHORIZED';
    throw e;
  }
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
    thumbnail: withToken(p.thumbnailUrl) || null,
    // 直接下载链接带 token；terrainUrl 由 Cesium 以请求头方式鉴权
    imageryUrl: withToken(p.imageryUrl),
    terrainMeshUrl: withToken(p.terrainMeshUrl),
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

export async function saveProjectThumbnail(id, dataUrl, allowAuthRetry = true) {
  // 后端 PUT 接受 text/plain (dataURL 或 base64)
  const r = await fetch(`${BASE}/api/v1/projects/${id}/thumbnail`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain', ...authHeaders() },
    body: dataUrl,
  });
  if (r.status === 401 && allowAuthRetry && promptForToken()) {
    return saveProjectThumbnail(id, dataUrl, false);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

// ---------- 创建 + 进度 ----------
export async function createProjectWithJob(payload, onUpdate) {
  const data = await request('/api/v1/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const id = data.project.id;

  let stopped = false;
  let source = null;
  let timer = null;
  let lastProgress = data.project.progress || 0;
  let lastMessage = data.project.message || '排队中';
  let lastPhase = data.project.phase || 'queued';

  const emit = (patch = {}) => {
    if (typeof patch.progress === 'number' && patch.progress >= 0) lastProgress = patch.progress;
    if (patch.message) lastMessage = patch.message;
    if (patch.phase) lastPhase = patch.phase;
    if (onUpdate) {
      onUpdate({
        phase: lastPhase,
        progress: lastProgress,
        message: lastMessage,
        status: patch.status,
        error: patch.error,
      });
    }
  };

  emit({
    phase: data.project.phase || 'queued',
    progress: data.project.progress || 0,
    message: data.project.message || '排队中',
    status: data.project.status,
  });

  const stop = () => {
    stopped = true;
    if (source) { try { source.close(); } catch {} source = null; }
    if (timer) { clearTimeout(timer); timer = null; }
  };

  const statusToPhase = (s) => ({
    ready: 'ready', failed: 'failed', cancelled: 'cancelled', queued: 'queued',
  }[s] || lastPhase);

  const finish = (p) => {
    if (!p) return;
    emit({
      phase: p.phase || statusToPhase(p.status),
      progress: typeof p.progress === 'number' ? p.progress : undefined,
      message: p.message,
      status: p.status,
      error: p.error,
    });
  };

  // EventSource 不可用（或连接被关闭）时退回轮询。
  const startPolling = () => {
    const poll = async () => {
      if (stopped) return;
      try {
        const d = await request(`/api/v1/projects/${id}`);
        const p = d.project;
        emit({ phase: p.phase, progress: p.progress, message: p.message, status: p.status });
        if (['ready', 'failed', 'cancelled'].includes(p.status)) {
          stopped = true;
          return;
        }
      } catch { /* 网络抖动，继续轮询 */ }
      if (!stopped) timer = setTimeout(poll, 800);
    };
    timer = setTimeout(poll, 50);
  };

  if (typeof EventSource !== 'undefined') {
    try {
      source = new EventSource(`${BASE}${withToken(`/api/v1/projects/${id}/events`)}`);
      source.addEventListener('snapshot', (ev) => {
        try {
          const p = JSON.parse(ev.data);
          emit({ phase: p.phase, progress: p.progress, message: p.message, status: p.status });
        } catch {}
      });
      source.addEventListener('progress', (ev) => {
        try {
          const e = JSON.parse(ev.data);
          emit({
            phase: e.phase || lastPhase,
            progress: typeof e.progress === 'number' ? e.progress : undefined,
            message: e.message,
          });
        } catch {}
      });
      source.addEventListener('done', (ev) => {
        try { finish(JSON.parse(ev.data)); } catch {}
        stop();
      });
      source.onerror = () => {
        // CONNECTING 表示浏览器会自动重连；CLOSED 才需要退回轮询。
        if (stopped) return;
        if (source && source.readyState === EventSource.CLOSED) {
          stop();
          stopped = false;
          startPolling();
        }
      };
    } catch {
      startPolling();
    }
  } else {
    startPolling();
  }

  // 返回 **取消函数**（region.js 里 removeHandler() 直接调用）
  return async function cancel() {
    stop();
    try { await cancelProject(id); } catch {}
    if (onUpdate) {
      onUpdate({ phase: 'cancelled', progress: lastProgress, message: '已取消', status: 'cancelled' });
    }
  };
}

// ---------- 兼容旧签名 ----------
export function setForceFail() { /* Phase 2 无 mock，保留空实现 */ }
export async function retryProject() { /* no-op */ return null; }
