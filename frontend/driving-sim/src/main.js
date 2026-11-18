// main.js - GeoForge 驾驶仿真实验室主入口
import { DrivingScene } from './scene.js';
import { generateScenario } from './scenario.js';
import { Vehicle } from './vehicle.js';
import { AutoPilot } from './autopilot.js';
import { DataRecorder } from './recorder.js';
import { setupGauge } from './gauges.js';
import { setupCharts, updateSpeedChart, updateAccelChart, updateFuelChart, updateRiskChart, bindChartTabs, echarts } from './charts.js';
import { SafetyEngine } from '../safety/safety-engine.js';

// ========== 全局状态 ==========
const state = {
  running: false,
  timeScale: 1,
  simT: 0,
  mode: 'autopilot',
  currentScenario: null,
  vehicle: null,
  autopilot: null,
  scene: null,
  recorder: new DataRecorder(1200),
  frameCount: 0,
  lastFpsTime: performance.now(),
  keys: {}
};

// ========== UI 引用 ==========
const ui = {
  btnStart: document.getElementById('btn-start'),
  btnPause: document.getElementById('btn-pause'),
  btnStep: document.getElementById('btn-step'),
  btnReset: document.getElementById('btn-reset'),
  btnView: document.getElementById('btn-view'),
  btnGenerate: document.getElementById('btn-generate'),
  btnCSV: document.getElementById('btn-csv'),

  timeScale: document.getElementById('time-scale'),
  driveMode: document.getElementById('drive-mode'),

  scnType: document.getElementById('scn-type'),
  scnDensity: document.getElementById('scn-density'),
  scnWeather: document.getElementById('scn-weather'),
  scnEvent: document.getElementById('scn-event'),

  adasAcc: document.getElementById('adas-acc'),
  adasLka: document.getElementById('adas-lka'),
  adasAeb: document.getElementById('adas-aeb'),
  adasLdw: document.getElementById('adas-ldw'),

  scenarioLabel: document.getElementById('scenario-label'),
  fpsLabel: document.getElementById('fps-label'),
  cameraLabel: document.getElementById('camera-label'),

  gaugeSpeed: document.querySelector('#gauge-speed canvas'),
  gaugeRpm: document.querySelector('#gauge-rpm canvas'),

  mAx: document.getElementById('m-ax'),
  mAy: document.getElementById('m-ay'),
  mFc: document.getElementById('m-fc'),
  mSw: document.getElementById('m-sw'),
  mFd: document.getElementById('m-fd'),
  mTtc: document.getElementById('m-ttc'),

  gearBox: document.getElementById('gear-box'),
  gearText: document.getElementById('gear-text'),

  safetyScore: document.getElementById('safety-score'),
  safetySub: document.getElementById('safety-sub'),
  eventLog: document.getElementById('event-log'),

  alertBar: document.getElementById('alert-bar'),
  alertIcon: document.getElementById('alert-icon'),
  alertText: document.getElementById('alert-text'),

  charts: null
};

// ========== 初始化 ==========
function init() {
  // 1) 三维场景
  state.scene = new DrivingScene(document.getElementById('scene-canvas'));

  // 2) 仪表盘
  const speedGauge = setupGauge(ui.gaugeSpeed);
  const rpmGauge = setupGauge(ui.gaugeRpm);

  // 3) ECharts
  ui.charts = setupCharts();
  bindChartTabs();

  // 4) 默认工况 + 车辆
  generateAndLoadScenario();

  // 5) 事件绑定
  bindUI();

  // 6) 键盘
  bindKeyboard();

  // 7) 主循环
  requestAnimationFrame(loop);

  // 保存到 state 供 draw 使用
  state.gauges = { speedGauge, rpmGauge };
}

// ========== 生成并加载工况 ==========
function generateAndLoadScenario() {
  const scenario = generateScenario({
    type: ui.scnType.value,
    density: ui.scnDensity.value,
    weather: ui.scnWeather.value,
    event: ui.scnEvent.value
  });
  state.currentScenario = scenario;

  // 车辆
  state.vehicle = new Vehicle({ speedLimit: scenario.preset.speedLimit });
  state.vehicle.speedLimit = scenario.preset.speedLimit;
  state.vehicle.y = 0; // 初始居中

  // 自动驾驶
  state.autopilot = new AutoPilot(state.vehicle, {
    acc: ui.adasAcc.checked,
    lka: ui.adasLka.checked,
    aeb: ui.adasAeb.checked,
    ldw: ui.adasLdw.checked
  });
  state.autopilot.laneWidth = scenario.preset.laneWidth;

  // 安全评价引擎
  state.safetyEngine = new SafetyEngine({
    scenarioType: scenario.meta.type,
    weather: scenario.meta.weather,
    friction: scenario.weather.friction,
    visibility: scenario.weather.visibility
  });

  // 重置场景
  state.scene.build(scenario);
  state.scene.setEgoPose(state.vehicle.x, state.vehicle.y, 0);

  // 重置状态
  state.simT = 0;
  state.recorder.reset();
  state.recorder.logEvent(0, 'info', `工况加载：${scenario.meta.label}`);

  // HUD
  ui.scenarioLabel.textContent = `工况：${scenario.meta.label}`;
}

// ========== UI 事件 ==========
function bindUI() {
  ui.btnStart.addEventListener('click', () => {
    state.running = true;
    ui.btnStart.textContent = '▶ 运行中';
    ui.recorder.logEvent(state.simT, 'info', '仿真启动');
  });
  ui.btnPause.addEventListener('click', () => {
    state.running = false;
    ui.btnStart.textContent = '▶ 开始';
    ui.recorder.logEvent(state.simT, 'info', '仿真暂停');
  });
  ui.btnStep.addEventListener('click', () => {
    stepOnce(0.1);
  });
  ui.btnReset.addEventListener('click', () => {
    generateAndLoadScenario();
    state.running = false;
    ui.btnStart.textContent = '▶ 开始';
  });
  ui.btnView.addEventListener('click', () => {
    const name = state.scene.switchView();
    ui.cameraLabel.textContent = `视角：${name}`;
  });
  ui.btnGenerate.addEventListener('click', () => {
    generateAndLoadScenario();
    state.running = false;
    ui.btnStart.textContent = '▶ 开始';
  });
  ui.btnCSV.addEventListener('click', () => state.recorder.downloadCSV());

  // 安全评价按钮
  const btnSafetyEval = document.getElementById('btn-safety-eval');
  btnSafetyEval?.addEventListener('click', () => evaluateSafetyReport());

  // 雷达图（ECharts）
  ui.safetyRadar = echarts.init(document.getElementById('safety-radar'), null, { renderer: 'canvas' });

  ui.timeScale.addEventListener('change', () => {
    state.timeScale = parseFloat(ui.timeScale.value);
  });
  ui.driveMode.addEventListener('change', () => {
    state.mode = ui.driveMode.value;
    state.recorder.logEvent(state.simT, 'info', `切换到 ${state.mode === 'autopilot' ? '自动驾驶' : '手动驾驶'} 模式`);
  });

  // ADAS 开关
  ['acc', 'lka', 'aeb', 'ldw'].forEach(k => {
    const el = document.getElementById('adas-' + k);
    el.addEventListener('change', () => {
      state.autopilot?.setAdasEnabled(k, el.checked);
    });
  });
}

// ========== 键盘 ==========
function bindKeyboard() {
  window.addEventListener('keydown', e => {
    state.keys[e.code] = true;
    if (e.code === 'Space') {
      e.preventDefault();
      state.running = !state.running;
    }
    if (e.code === 'Digit1') state.vehicle.gear = 'P';
    if (e.code === 'Digit2') state.vehicle.gear = 'R';
    if (e.code === 'Digit3') state.vehicle.gear = 'N';
    if (e.code === 'Digit4') state.vehicle.gear = 'D';
    ui.gearBox.className = 'gear-box ' + state.vehicle.gear;
    ui.gearBox.textContent = state.vehicle.gear;
  });
  window.addEventListener('keyup', e => { state.keys[e.code] = false; });
}

// ========== 主循环 ==========
let lastTime = performance.now();
function loop(now) {
  requestAnimationFrame(loop);

  let dt = (now - lastTime) / 1000;
  lastTime = now;
  dt = Math.min(dt, 0.05); // 避免跳变

  // FPS
  state.frameCount++;
  if (now - state.lastFpsTime > 1000) {
    const fps = Math.round(state.frameCount * 1000 / (now - state.lastFpsTime));
    ui.fpsLabel.textContent = `FPS ${fps}`;
    state.frameCount = 0;
    state.lastFpsTime = now;
  }

  if (state.running) stepOnce(dt * state.timeScale);

  // 无论是否运行，都渲染场景（保证场景可交互）
  state.scene.render();
  state.scene.updateCamera();
  drawUI();
}

function stepOnce(dtSim) {
  state.simT += dtSim;

  const v = state.vehicle;
  const at = state.autopilot;
  const sc = state.currentScenario;

  // 驾驶模式：手动 or 自动
  let controls;
  if (state.mode === 'autopilot') {
    // 确保档位在 D
    if (v.gear !== 'D' && v.gear !== 'N') v.gear = 'D';
    // 感知
    const traffic = sc.traffic.map(t => ({ x: t.x, y: t.y, laneY: t.y, lane: t.lane, speedKmh: t.vx }));
    at.perceive(v.x, v.y, v.heading, traffic);
    // 决策
    const adasOut = at.update(dtSim);
    controls = adasOut.controls;
    // 特殊事件触发
    handleSpecialEvents(dtSim, v, adasOut);
  } else {
    // 手动模式
    const k = state.keys;
    let thr = 0, brk = 0, steer = 0;
    if (k['KeyW'] || k['ArrowUp']) thr = 1.0;
    if (k['KeyS'] || k['ArrowDown']) brk = 1.0;
    if (k['KeyA'] || k['ArrowLeft']) steer = -0.3;
    if (k['KeyD'] || k['ArrowRight']) steer = 0.3;
    controls = { throttle: thr, brake: brk, steering: steer };
  }

  // 应用控制
  v.throttle = controls.throttle;
  v.brake = controls.brake;
  v.steering = controls.steering;

  // 车道中心偏移（用于 LKA/LDW）
  const laneCenter = 0; // 简化：假设车道中心 y=0
  at.laneCenterOffset = v.y - laneCenter;

  // 更新车辆
  const out = v.step(dtSim, sc.weather.friction);

  // 三维同步
  state.scene.setEgoPose(v.x, v.y, v.heading);
  state.scene.updateTraffic(dtSim);
  state.scene.updateEvents(dtSim, v.x);

  // 记录
  const sample = {
    t: +state.simT.toFixed(3),
    speedKmh: +out.speedKmh.toFixed(2),
    ax: +out.ax.toFixed(3),
    ay: +out.ay.toFixed(3),
    rpm: Math.round(out.rpm),
    gear: out.gear,
    fuelConsumption: +v.instantaneousFuelConsumption().toFixed(2),
    steeringDeg: +(v.steering * 180 / Math.PI).toFixed(1),
    brake: v.brake,
    throttle: v.throttle,
    ttc: at.leadingVehicle && at.leadingVehicle.relSpeed < 0 && at.leadingVehicle.distance > 0
      ? +(at.leadingVehicle.distance / -at.leadingVehicle.relSpeed).toFixed(2) : Infinity,
    frontDistance: at.leadingVehicle ? +at.leadingVehicle.distance.toFixed(1) : Infinity,
    speedLimit: sc.preset.speedLimit,
    laneOffset: +at.laneCenterOffset.toFixed(2),    // 车道安全维度用
    yawRate: +v.yawRate.toFixed(3)                  // 车道安全维度用
  };
  state.recorder.push(sample);

  // 档位自动更新显示
  if (v.gear === 'D') {
    ui.gearBox.className = 'gear-box D';
    ui.gearBox.textContent = 'D';
  }
}

// ========== 特殊事件触发 ==========
const eventTriggered = new Set();
function handleSpecialEvents(dtSim, v, adasOut) {
  const sc = state.currentScenario;
  if (!sc.specialEvent) return;
  const ev = sc.specialEvent;
  const key = `${ev.type}_${ev.triggerX}`;

  // 触发时机：主车接近 triggerX
  if (v.x >= ev.triggerX && !eventTriggered.has(key)) {
    eventTriggered.add(key);
    state.recorder.logEvent(state.simT, ev.severity === 'critical' ? 'danger' : 'warn', `事件触发：${ev.label}`);

    if (ev.type === 'brake') {
      // 前车急刹 → 注入一个前车对象（用 AEB 逻辑自动处理）
    } else if (ev.type === 'cutin') {
      state.recorder.logEvent(state.simT, 'warn', '⚠ 有车辆切入本车道');
    } else if (ev.type === 'pedestrian') {
      state.recorder.logEvent(state.simT, 'danger', '🚨 行人横穿！');
      showAlert('🚨 行人横穿！AEB 介入', 'danger');
      state.vehicle.brake = 1.0;
    }
  }

  // ADAS 告警提示
  if (adasOut.alerts && adasOut.alerts.length) {
    const lastAlert = adasOut.alerts[adasOut.alerts.length - 1];
    showAlert(lastAlert.text, lastAlert.level);
    if (lastAlert.level !== 'info') {
      state.recorder.logEvent(state.simT, lastAlert.level === 'danger' ? 'danger' : 'warn', lastAlert.text);
    }
  }
}

// ========== UI 绘制 ==========
let alertHideTimer = null;
function showAlert(text, level = 'warn') {
  ui.alertText.textContent = text;
  ui.alertBar.classList.remove('hidden');
  ui.alertBar.style.background = level === 'danger' ? 'rgba(255, 107, 107, 0.92)'
                               : level === 'warn'   ? 'rgba(255, 217, 61, 0.92)'
                               : 'rgba(62, 230, 160, 0.92)';
  clearTimeout(alertHideTimer);
  alertHideTimer = setTimeout(() => ui.alertBar.classList.add('hidden'), 3000);
}

function drawUI() {
  const v = state.vehicle;
  if (!v) return;
  const { speedGauge, rpmGauge } = state.gauges;

  // 仪表盘
  speedGauge.draw({
    value: v.speed * 3.6,
    max: 240,
    tickStep: 20,
    label: 'km/h',
    dangerZone: v.speedLimit / 240,
    dangerColor: '#ff6b6b'
  });
  rpmGauge.draw({
    value: v.rpm / 1000,
    max: 7,
    tickStep: 1,
    label: '×1000 rpm',
    dangerZone: 0.85,
    dangerColor: '#ff6b6b'
  });

  // 主车档位 UI
  ui.gearBox.textContent = v.gear;
  ui.gearBox.className = 'gear-box ' + v.gear;
  const gearName = { P: '驻车', R: '倒车', N: '空挡', D: '行驶' }[v.gear] || '—';
  ui.gearText.textContent = `${gearName}（自动档 ${v.autoGear}） · T = ${state.simT.toFixed(1)} s`;

  // 指标
  ui.mAx.textContent = v.ax.toFixed(2);
  ui.mAy.textContent = v.ay.toFixed(2);
  ui.mFc.textContent = v.instantaneousFuelConsumption().toFixed(2);
  ui.mSw.textContent = (v.steering * 180 / Math.PI).toFixed(1);

  const at = state.autopilot;
  const fd = at.leadingVehicle ? at.leadingVehicle.distance.toFixed(1) + ' m' : '∞';
  ui.mFd.textContent = fd;
  const ttcVal = at.leadingVehicle && at.leadingVehicle.relSpeed < 0 && at.leadingVehicle.distance > 0
    ? (at.leadingVehicle.distance / -at.leadingVehicle.relSpeed).toFixed(2)
    : '—';
  ui.mTtc.textContent = ttcVal;

  // 日志
  renderEventLog();

  // 安全评分
  const ss = state.recorder.safetySummary();
  ui.safetyScore.textContent = ss.score;
  ui.safetyScore.className = 'score-value' + (ss.tone === 'danger' ? ' danger' : ss.tone === 'warn' ? ' warn' : '');
  ui.safetySub.textContent = ss.label;

  // 图表（每 6 帧刷新一次）
  if (state.frameCount % 6 === 0) refreshCharts();
}

let chartKeys = ['speed', 'accel', 'fuel', 'risk'];
function refreshCharts() {
  const tail = state.recorder.tail(240);
  if (!tail.length) return;
  if (ui.charts.speed) updateSpeedChart(ui.charts.speed, tail);
  if (ui.charts.accel) updateAccelChart(ui.charts.accel, tail);
  if (ui.charts.fuel) updateFuelChart(ui.charts.fuel, tail);
  if (ui.charts.risk) updateRiskChart(ui.charts.risk, tail);
}

function renderEventLog() {
  const el = ui.eventLog;
  const events = state.recorder.events.slice(-60);
  // 差量渲染（只在有新事件时重绘）
  if (el.childElementCount !== events.length) {
    el.innerHTML = events.map(e =>
      `<div class="event-line ${e.level}"><span class="ts">[${e.ts.toFixed(1)}s]</span>${e.text}</div>`
    ).join('');
    el.scrollTop = el.scrollHeight;
  }
}

// ========== 公路安全性评价 ==========
function evaluateSafetyReport() {
  if (!state.safetyEngine || !state.recorder.samples.length) {
    alert('请先运行一段仿真，积累数据后再生成安全评价');
    return;
  }
  const sc = state.currentScenario;
  const report = state.safetyEngine.evaluate({
    samples: state.recorder.samples,
    events: state.recorder.events,
    scenarioMeta: {
      label: sc.meta.label,
      laneWidth: sc.preset.laneWidth,
      speedLimit: sc.preset.speedLimit,
      weather: sc.meta.weather,
      type: sc.meta.type
    }
  });

  // 显示雷达图
  if (ui.safetyRadar && report.chartData.radar.indicator.length) {
    ui.safetyRadar.setOption({
      tooltip: {},
      radar: {
        indicator: report.chartData.radar.indicator,
        center: ['50%', '55%'], radius: '62%',
        axisName: { color: '#a6b0bf', fontSize: 10 },
        splitLine: { lineStyle: { color: '#2c3644' } },
        splitArea: { areaStyle: { color: ['#0f1520', '#0a0d12'] } },
        axisLine: { lineStyle: { color: '#2c3644' } }
      },
      series: [{
        type: 'radar',
        data: [{
          value: report.chartData.radar.value,
          name: '安全得分',
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color: '#3ee6a0', width: 2 },
          itemStyle: { color: '#3ee6a0' },
          areaStyle: { color: 'rgba(62,230,160,0.22)' }
        }]
      }]
    }, true);
  }

  // 显示报告区域
  const area = document.getElementById('safety-report-area');
  if (area) area.style.display = 'block';

  // 综合评分 + 等级
  const idxEl = document.getElementById('report-index');
  const gradeEl = document.getElementById('report-grade');
  if (idxEl) {
    idxEl.textContent = report.safetyIndex.toFixed(1);
    idxEl.className = 'report-score-num ' + (report.safetyLevel?.tone || '');
  }
  if (gradeEl) {
    gradeEl.textContent = `${report.safetyLevel?.grade || '-'} 级 · ${report.safetyLevel?.label || ''}`;
  }

  // 6 维扣分卡片
  const dimsEl = document.getElementById('report-dims');
  if (dimsEl) {
    const dimNames = {
      ops_safe: '运行安全', conflict_safe: '冲突安全',
      car_follow: '跟车安全', lane_safe: '车道安全',
      env_safe: '环境安全', adas_eff: 'ADAS效能'
    };
    dimsEl.innerHTML = Object.entries(report.dimensions).map(([key, d]) => {
      const tone = d.score >= 75 ? '' : d.score >= 50 ? 'warn' : 'danger';
      return `<div class="dim-card">
        <div class="dim-name">${dimNames[key] || key}</div>
        <div class="dim-score ${tone}">${d.score.toFixed(0)}</div>
        <div class="dim-penalty">扣分 ${d.penalty.toFixed(1)}</div>
      </div>`;
    }).join('');
  }

  // 写入事件日志
  state.recorder.logEvent(state.simT, 'info',
    `公路安全评价生成：指数 ${report.safetyIndex.toFixed(1)} · ${report.safetyLevel?.grade} 级`);
}

// ========== 启动 ==========
init();
