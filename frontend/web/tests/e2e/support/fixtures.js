// E2E 公共夹具：项目数据、KML 样例与 /api mock。
import { expect } from '@playwright/test';

export const CAPABILITIES = {
  version: '0.1.0',
  terrainDemLevelRange: [1, 23],
  imageLevelRange: [1, 22],
  imagerySources: ['ArcGIS', 'OSM', '天地图（注）'],
  maxTiles: 4096,
  workspace: {
    id: 'default',
    quota: { maxProjects: 20, maxQueuedJobs: 4, maxDiskMb: 2048 },
    usage: { projects: 3, queuedJobs: 1, diskBytes: 0 },
  },
};

export function makeProject(overrides = {}) {
  return {
    id: 'p-ready-001',
    name: '北京 示范区',
    region: [[116.1, 39.9], [116.5, 39.9], [116.5, 40.2], [116.1, 40.2]],
    params: {
      demLevel: 14,
      includeImagery: true,
      imageLevel: 16,
      mapSource: 'ArcGIS',
      threads: 4,
      mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
    },
    bbox: [116.1, 39.9, 116.5, 40.2],
    areaSqKm: 1620.5,
    perimeterKm: 134.81,
    status: 'ready',
    phase: 'ready',
    progress: 1,
    message: '下载完成',
    tiles: { terrain: 4, imagery: 6, packed: 22 },
    thumbnailUrl: '',
    terrainUrl: '/api/v1/projects/p-ready-001/tiles/',
    imageryUrl: '/api/v1/projects/p-ready-001/artifacts/imagery.jpg',
    terrainMeshUrl: '/api/v1/projects/p-ready-001/artifacts/terrain.mesh',
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-01T08:05:00Z',
    ...overrides,
  };
}

export const DEFAULT_PROJECTS = [
  makeProject(),
  makeProject({
    id: 'p-failed-002',
    name: '失败项目',
    status: 'failed',
    phase: 'failed',
    progress: 0.15,
    message: '瓦片下载失败',
    tiles: { terrain: 0, imagery: 0, packed: 0 },
    error: { code: 'Tile', message: '瓦片下载失败: level=8 x=1 y=1' },
    createdAt: '2026-11-02T08:00:00Z',
  }),
  makeProject({
    id: 'p-run-003',
    name: '进行中项目',
    status: 'downloading',
    phase: 'terrain',
    progress: 0.42,
    message: '下载地形瓦片',
    tiles: { terrain: 0, imagery: 0, packed: 0 },
    createdAt: '2026-11-03T08:00:00Z',
  }),
];

export const KML_VALID = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>测试区域</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              116.10,39.90,0 116.20,39.90,0 116.20,40.00,0 116.10,40.00,0 116.10,39.90,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

// 蝴蝶结自交环：应触发“区域自交或重叠”校验
export const KML_SELF_INTERSECT = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>自交区域</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              116.00,39.90,0 116.20,40.00,0 116.20,39.90,0 116.00,40.00,0 116.00,39.90,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

function json(body, status = 200) {
  return { status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) };
}

const sse = (body) => ({
  status: 200,
  headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  body,
});

/**
 * 安装 /api mock，并拦截外网请求（底图 / CDN），让回归可离线、可重复。
 * @param {import('@playwright/test').Page} page
 * @param {{ projects?: object[], unauthorized?: boolean, sseBody?: string }} options
 */
export async function installApiMock(page, options = {}) {
  const state = {
    projects: (options.projects || DEFAULT_PROJECTS).map(p => ({ ...p })),
    createCalls: 0,
    cancelCalls: 0,
    lastCreateBody: null,
  };

  await page.route('**/api/**', async (route) => {
    if (options.unauthorized) {
      return route.fulfill(json({ ok: false, error: { code: 'UNAUTHORIZED', message: '需要访问令牌' } }, 401));
    }
    const req = route.request();
    const { pathname } = new URL(req.url());
    const method = req.method();

    if (pathname === '/api/v1/capabilities') {
      return route.fulfill(json({ ok: true, capabilities: CAPABILITIES }));
    }
    if (pathname === '/api/v1/projects' && method === 'GET') {
      return route.fulfill(json({ ok: true, workspace: 'default', projects: state.projects }));
    }
    if (pathname === '/api/v1/projects' && method === 'POST') {
      state.createCalls += 1;
      const body = JSON.parse(req.postData() || '{}');
      state.lastCreateBody = body;
      const created = makeProject({
        id: 'p-new-900',
        name: body.name || '未命名项目',
        region: body.region || [],
        params: body.params || {},
        status: 'queued',
        phase: 'queued',
        progress: 0,
        message: '排队中',
        tiles: { terrain: 0, imagery: 0, packed: 0 },
        createdAt: '2026-11-13T12:00:00Z',
      });
      state.projects = [created, ...state.projects];
      return route.fulfill(json({ ok: true, project: created }, 201));
    }

    const detail = pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (detail && method === 'GET') {
      const p = state.projects.find(x => x.id === detail[1]);
      return p
        ? route.fulfill(json({ ok: true, project: p }))
        : route.fulfill(json({ ok: false, error: { code: 'NOT_FOUND', message: '项目不存在' } }, 404));
    }
    if (detail && method === 'DELETE') {
      state.projects = state.projects.filter(x => x.id !== detail[1]);
      return route.fulfill(json({ ok: true }));
    }
    if (pathname.endsWith('/cancel')) {
      state.cancelCalls += 1;
      return route.fulfill(json({ ok: true }));
    }
    if (pathname.endsWith('/events')) {
      return route.fulfill(sse(options.sseBody || ''));
    }
    if (pathname.endsWith('/tiles/layer.json')) {
      return route.fulfill(json({
        tilejson: '2.0.0',
        format: 'quantized-mesh-1.0',
        version: '1.0',
        scheme: 'tms',
        tiles: ['{z}/{x}/{y}.terrain'],
        minzoom: 0,
        maxzoom: 0,
      }));
    }
    if (pathname.includes('/tiles/') || pathname.includes('/artifacts/') || pathname.includes('/thumbnail')) {
      return route.abort();
    }
    return route.fulfill(json({ ok: true }));
  });

  // 外网底图 / CDN 一律阻断，避免真实网络导致抖动。
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:5173)/, r => r.abort());

  return state;
}

// 等 Cesium 初始化完成（loader 隐藏），再断言页面内容。
export async function waitForApp(page) {
  await expect(page.locator('#loader')).toHaveClass(/hidden/, { timeout: 30000 });
}
