// geo.js —— 球面几何 / 面积 / 自交 / KML 解析 / 瓦片估算
// 所有坐标均为 [lng, lat] 数值数组，坐标对顺序为 [x, y]。

const EARTH_RADIUS_M = 6371008.8;

// ---------- 工具 ----------

export function toDeg(r) { return r * 180 / Math.PI; }
export function toRad(d) { return d * Math.PI / 180; }

export function ringBBox(ring) {
  if (!ring || !ring.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

// 闭合并去重；空/不足 2 点返回空数组
export function closeRing(ring) {
  if (!ring || ring.length < 2) return [];
  const out = [];
  let prev;
  for (const p of ring) {
    const [x, y] = p;
    if (prev && Math.abs(x - prev[0]) < 1e-12 && Math.abs(y - prev[1]) < 1e-12) continue;
    out.push([x, y]);
    prev = [x, y];
  }
  if (out.length > 1) {
    const f = out[0], l = out[out.length - 1];
    if (Math.abs(f[0] - l[0]) > 1e-12 || Math.abs(f[1] - l[1]) > 1e-12) out.push([f[0], f[1]]);
  }
  return out;
}

// ---------- 球面几何 ----------

// 两点间大圆距离（m）
export function haversineM([x1, y1], [x2, y2]) {
  const p1 = toRad(y1), p2 = toRad(y2);
  const dL = toRad(x2 - x1);
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dL / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function ringPerimeterM(ring) {
  if (!ring || ring.length < 2) return 0;
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += haversineM(ring[i], ring[i + 1]);
  return s;
}

// 球面多边形面积（切平面投影 + Shoelace），单位 m²
// 对中小区域（几百 km²）误差 < 3%，输入 ring 应已闭合（首尾相同）
export function ringSphericalAreaM2(ring) {
  if (!ring || ring.length < 4) return 0;
  // 去闭合
  const pts = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.slice(0, -1) : ring;
  const n = pts.length;
  if (n < 3) return 0;

  // bbox 中心作投影原点
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const [x, y] of pts) {
    if (x < minLon) minLon = x;
    if (x > maxLon) maxLon = x;
    if (y < minLat) minLat = y;
    if (y > maxLat) maxLat = y;
  }
  const lon0 = toRad((minLon + maxLon) / 2);
  const lat0 = toRad((minLat + maxLat) / 2);
  const cosLat0 = Math.cos(lat0);

  // 投影到米
  const xy = pts.map(([x, y]) => {
    const lon = toRad(x), lat = toRad(y);
    return [(lon - lon0) * cosLat0 * EARTH_RADIUS_M, (lat - lat0) * EARTH_RADIUS_M];
  });

  // Shoelace
  let s = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s += xy[i][0] * xy[j][1] - xy[j][0] * xy[i][1];
  }
  return Math.abs(s) * 0.5;
}

// ---------- 自交检测 ----------

function segmentsIntersect(p1, p2, p3, p4) {
  // 严格相交（不含端点）
  const ccw = (a, b, c) => (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
  const onSeg = (a, b, c) => Math.min(a[0], b[0]) - 1e-12 <= c[0] && c[0] <= Math.max(a[0], b[0]) + 1e-12
                         && Math.min(a[1], b[1]) - 1e-12 <= c[1] && c[1] <= Math.max(a[1], b[1]) + 1e-12;
  const d1 = ccw(p3, p4, p1) !== ccw(p3, p4, p2);
  const d2 = ccw(p1, p2, p3) !== ccw(p1, p2, p4);
  if (d1 && d2) return true;
  if (onSeg(p3, p4, p1) || onSeg(p3, p4, p2) || onSeg(p1, p2, p3) || onSeg(p1, p2, p4)) return true;
  return false;
}

// 检测 ring 是否自交；相邻边共享端点不算相交
export function ringSelfIntersects(ring) {
  if (!ring || ring.length < 5) return false; // 闭合后至少 5 点才有非相邻边
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // 首尾边共享端点，不判
      if (segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) return true;
    }
  }
  return false;
}

// ---------- 校验 ----------

export function validateRing(rawRing, options = {}) {
  const { maxPoints = 500, maxSpanDeg = 180, minLat = -89.9, maxLat = 89.9 } = options;
  const errs = [];
  const ring = closeRing(rawRing || []);

  if (ring.length < 4) errs.push('至少需要 3 个有效顶点');
  else {
    const nonCloseCount = ring.length - 1;
    if (nonCloseCount > maxPoints) errs.push(`顶点数超过 ${maxPoints}`);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x, y] = ring[i];
      if (!isFinite(x) || !isFinite(y)) { errs.push('坐标含无效数值'); break; }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (maxX - minX > maxSpanDeg) errs.push('经度跨度超过 180°');
    if (minY < minLat || maxY > maxLat) errs.push('纬度超出 ±89.9°');

    if (errs.length === 0 && ringSelfIntersects(ring)) errs.push('区域自交或重叠');
  }

  const area = ringSphericalAreaM2(ring);
  if (errs.length === 0 && area < 1) errs.push('区域面积过小或无效');

  return { ring, valid: errs.length === 0, errors: errs, areaM2: area };
}

// ---------- KML 解析 ----------

export function parseKmlXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('KML 解析失败');

  const polygons = [];
  const ns = /namespace/.test(doc.documentElement.tagName) ? '' : ''; // KML 可能带命名空间
  // 先取所有 Polygon，再递归 MultiGeometry
  const extractRings = (el) => {
    if (!el) return [];
    const out = [];
    const polys = el.getElementsByTagName('Polygon');
    for (let i = 0; i < polys.length; i++) {
      const poly = polys[i];
      const outer = poly.getElementsByTagName('outerBoundaryIs')[0];
      const ring = outer ? extractLinearRing(outer) : [];
      const inners = [];
      const innerEls = poly.getElementsByTagName('innerBoundaryIs');
      for (let j = 0; j < innerEls.length; j++) inners.push(extractLinearRing(innerEls[j]));
      out.push({ ring, inners });
    }
    return out;
  };
  const extractLinearRing = (boundaryEl) => {
    const lr = boundaryEl.getElementsByTagName('LinearRing')[0];
    if (!lr) return [];
    const coordsEl = lr.getElementsByTagName('coordinates')[0];
    if (!coordsEl) return [];
    const text = coordsEl.textContent || '';
    const ring = [];
    for (const tuple of text.trim().split(/\s+/)) {
      const parts = tuple.split(',');
      if (parts.length >= 2) {
        const x = parseFloat(parts[0]);
        const y = parseFloat(parts[1]);
        if (isFinite(x) && isFinite(y)) ring.push([x, y]);
      }
    }
    return ring;
  };

  // 从 Placemark 开始取
  const placemarks = doc.getElementsByTagName('Placemark');
  for (let i = 0; i < placemarks.length; i++) {
    const pm = placemarks[i];
    const nameEl = pm.getElementsByTagName('name')[0];
    const name = nameEl ? nameEl.textContent.trim() : `区域 ${i + 1}`;
    const polys = extractRings(pm);
    for (const p of polys) {
      if (p.ring.length >= 3) polygons.push({ name, ring: closeRing(p.ring), hasInner: p.inners.length > 0 });
    }
  }
  return polygons;
}

// ---------- 瓦片估算 ----------

// Global-geodetic（Cesium GeographicTilingScheme）z 级覆盖数：2^(z+1) × 2^z
// Web Mercator（ImageryProvider 默认）z 级覆盖数：2^z × 2^z
export function estimateTerrainTileCount(bbox, z) {
  const [x1, y1, x2, y2] = bbox;
  const zPowX = 1 << (z + 1); // 2^(z+1)
  const zPowY = 1 << z;
  const lx = Math.max(0, Math.floor((x1 + 180) / 360 * zPowX));
  const ux = Math.min(zPowX, Math.ceil((x2 + 180) / 360 * zPowX));
  const ly = Math.max(0, Math.floor((90 - y2) / 180 * zPowY));
  const uy = Math.min(zPowY, Math.ceil((90 - y1) / 180 * zPowY));
  return Math.max(0, (ux - lx) * (uy - ly));
}

export function estimateImageryTileCount(bbox, z) {
  const [x1, y1, x2, y2] = bbox;
  const zPow = 1 << z;
  // Web Mercator 范围 [-180, 180] × 墨卡托纬度（近似）
  const mercY = (lat) => toDeg(Math.log(Math.tan(Math.PI / 4 + toRad(lat) / 2)));
  const mY1 = mercY(y1), mY2 = mercY(y2);
  const lx = Math.max(0, Math.floor((x1 + 180) / 360 * zPow));
  const ux = Math.min(zPow, Math.ceil((x2 + 180) / 360 * zPow));
  const ly = Math.max(0, Math.floor((180 - mY2) / 360 * zPow));
  const uy = Math.min(zPow, Math.ceil((180 - mY1) / 360 * zPow));
  return Math.max(0, (ux - lx) * (uy - ly));
}
