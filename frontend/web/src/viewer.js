// viewer.js —— Cesium Viewer 单例；场景重置、底图、相机工具

import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';

// 禁用 Ion token（避免 defaultServer 尝试认证）
Cesium.Ion.defaultAccessToken = '';

let _viewer = null;
let _baseMapOk = false;
let _onStatusChange = null;

// 在 Viewer 构造前准备好底图 provider
async function buildBaseProvider() {
  // OSM（最稳定的公开瓦片，不需要任何 token）
  try {
    const osm = new Cesium.UrlTemplateImageryProvider({
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      credit: '© OpenStreetMap contributors',
      maximumLevel: 19,
    });
    await osm.readyPromise;
    return osm;
  } catch {}

  // ArcGIS World Imagery 卫星
  try {
    const arcgis = new Cesium.ArcGisMapServerImageryProvider({
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
      maximumLevel: 19,
    });
    await arcgis.readyPromise;
    return arcgis;
  } catch {}

  return null; // 纯椭球
}

export async function createViewer(containerId = 'cesiumContainer') {
  if (_viewer) return _viewer;

  const container = document.getElementById(containerId);

  // 关键：构造前先准备好 imageryProvider，Viewer 拿到后直接用，
  // 根本不会去触发 Ion 的 fromAssetId 默认底图加载链
  const baseProvider = await buildBaseProvider();

  _viewer = new Cesium.Viewer(container, {
    animation: false,
    timeline: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    baseLayerPicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    imageryProvider: baseProvider,
    shouldAnimate: true,
    orderIndependentTranslucency: false,
  });

  // 场景样式
  _viewer.scene.globe.enableLighting = true;
  _viewer.scene.skyAtmosphere.show = true;
  _viewer.scene.backgroundColor = Cesium.Color.fromCssColorString('#070B10');
  _viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0B1320');
  _viewer.scene.skyBox.show = false;
  _viewer.scene.sun.show = false;
  _viewer.scene.moon.show = false;
  _viewer.scene.fog.enabled = false;
  _viewer.scene.morphTo2D(0);

  _baseMapOk = !!baseProvider;
  emitStatus();
  return _viewer;
}

function emitStatus() {
  if (_onStatusChange) { _onStatusChange({ baseMapOk: _baseMapOk }); }
}

export function onStatusChange(fn) { _onStatusChange = fn; }
export function getViewer() { return _viewer; }
export function hasBaseMap() { return _baseMapOk; }

// ---------- 场景模式 ----------
export function morphTo2D(duration = 0.6) { if (_viewer) _viewer.scene.morphTo2D(duration); }
export function morphTo3D(duration = 0.6) { if (_viewer) _viewer.scene.morphTo3D(duration); }

// ---------- 相机 ----------
export function flyToBBox(bbox, options = {}) {
  if (!_viewer) return;
  const [x1, y1, x2, y2] = bbox;
  _viewer.camera.flyTo({
    destination: Cesium.Rectangle.fromDegrees(x1, y1, x2, y2),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-35), roll: 0 },
    duration: options.duration ?? 1.2,
    complete: options.onComplete,
  });
}

export function zoomToBBox(bbox, offsetDeg = 0.02) {
  if (!_viewer) return;
  const [x1, y1, x2, y2] = bbox;
  _viewer.camera.setView({
    destination: Cesium.Rectangle.fromDegrees(x1 - offsetDeg, y1 - offsetDeg, x2 + offsetDeg, y2 + offsetDeg),
  });
}

// ---------- 实体 ----------
export function clearProjectEntities() { if (_viewer) _viewer.entities.removeAll(); }

// ---------- 图层 ----------
export function setGridLayerVisible(visible) {
  if (!_viewer || !_viewer.imageryLayers) return;
  let layer = null;
  for (let i = 0; i < _viewer.imageryLayers.length; i++) {
    if (_viewer.imageryLayers.get(i).name === 'Grid') { layer = _viewer.imageryLayers.get(i); break; }
  }
  if (visible) {
    if (!layer) {
      const provider = new Cesium.GridImageryProvider({
        cells: 8,
        color: Cesium.Color.fromCssColorString('#22303D').withAlpha(0.6),
        glowColor: Cesium.Color.fromCssColorString('#1A2530').withAlpha(0.3),
        tileWidth: 256,
        tileHeight: 256,
      });
      layer = _viewer.imageryLayers.addImageryProvider(provider);
      if (layer) layer.name = 'Grid';
    }
    if (layer) layer.show = true;
  } else if (layer) {
    layer.show = false;
  }
}

// ---------- 事件 ----------
export function createPickHandler(onLeftClick) {
  if (!_viewer) return null;
  const handler = new Cesium.ScreenSpaceEventHandler(_viewer.scene.canvas);
  handler.setInputAction((m) => onLeftClick(m.position), Cesium.ScreenSpaceEventType.LEFT_CLICK);
  return handler;
}
export function removeHandler(handler) { if (handler) { try { handler.destroy(); } catch {} } }

// 销毁
export function dispose() {
  if (_viewer) { try { _viewer.destroy(); } catch {} _viewer = null; }
}
