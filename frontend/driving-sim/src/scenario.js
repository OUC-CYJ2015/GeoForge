// scenario.js - 智能驾驶工况生成器
// 根据场景类型、交通密度、天气和特殊事件，生成可执行的驾驶仿真工况描述

export const SCENARIO_PRESETS = {
  highway: {
    name: '高速公路',
    laneWidth: 3.75,
    lanesPerSide: 3,
    shoulderWidth: 2.5,
    speedLimit: 120,
    baseElevation: 0,
    roadLength: 4000,
    weatherAdjust: { clear: 1.0, cloudy: 0.95, rain: 0.75, night: 0.8, fog: 0.5 }
  },
  urban: {
    name: '城市快速路',
    laneWidth: 3.5,
    lanesPerSide: 2,
    shoulderWidth: 1.5,
    speedLimit: 80,
    baseElevation: 0,
    roadLength: 2500,
    weatherAdjust: { clear: 1.0, cloudy: 0.9, rain: 0.7, night: 0.75, fog: 0.45 }
  },
  rural: {
    name: '乡村道路',
    laneWidth: 3.25,
    lanesPerSide: 1,
    shoulderWidth: 1.0,
    speedLimit: 60,
    baseElevation: 30,
    roadLength: 3000,
    weatherAdjust: { clear: 1.0, cloudy: 0.88, rain: 0.6, night: 0.7, fog: 0.4 }
  },
  intersection: {
    name: '十字路口',
    laneWidth: 3.5,
    lanesPerSide: 2,
    shoulderWidth: 1.0,
    speedLimit: 50,
    baseElevation: 0,
    roadLength: 600,
    weatherAdjust: { clear: 1.0, cloudy: 0.9, rain: 0.65, night: 0.7, fog: 0.4 }
  }
};

// 事件类型
export const EVENT_TYPES = {
  none: null,
  cutin: { type: 'cutin', label: '前方车辆切入', severity: 'high' },
  brake: { type: 'brake', label: '前车急刹', severity: 'critical' },
  pedestrian: { type: 'pedestrian', label: '行人横穿', severity: 'critical' },
  obstacle: { type: 'obstacle', label: '路面障碍物', severity: 'medium' },
  construction: { type: 'construction', label: '施工围挡', severity: 'medium' }
};

// 天气参数
export const WEATHER_PARAMS = {
  clear:   { name: '晴',   visibility: 5000, friction: 1.0, sky: 0x87CEEB, ambient: 1.0, fogColor: 0xa0c0d8, fogDensity: 0.002 },
  cloudy:  { name: '多云', visibility: 3000, friction: 0.95, sky: 0x708090, ambient: 0.8, fogColor: 0x8090a0, fogDensity: 0.006 },
  rain:    { name: '小雨', visibility: 1200, friction: 0.6,  sky: 0x4a5568, ambient: 0.55, fogColor: 0x4a5568, fogDensity: 0.015 },
  night:   { name: '夜间', visibility: 400,  friction: 0.85, sky: 0x0a0d1a, ambient: 0.25, fogColor: 0x1a2230, fogDensity: 0.01 },
  fog:     { name: '雾天', visibility: 80,   friction: 0.5,  sky: 0xd0d0c8, ambient: 0.6, fogColor: 0xcccccc, fogDensity: 0.08 }
};

/**
 * 智能工况生成器入口
 * @param {Object} options { type, density, weather, event, seed }
 * @returns {Object} scenario 描述对象
 */
export function generateScenario(options = {}) {
  const opts = {
    type: options.type || 'highway',
    density: parseFloat(options.density ?? 0.6),
    weather: options.weather || 'clear',
    event: options.event || 'none',
    seed: options.seed ?? Math.floor(Math.random() * 1_000_000)
  };

  const preset = SCENARIO_PRESETS[opts.type];
  const weather = WEATHER_PARAMS[opts.weather];
  const event = EVENT_TYPES[opts.event] || null;

  // 基于种子的伪随机
  const rand = mulberry32(opts.seed);

  // 交通车流生成
  const traffic = generateTraffic(preset, opts.density, rand);

  // 特殊事件触发
  let specialEvent = null;
  if (event) {
    specialEvent = buildEvent(event, preset, rand);
  }

  return {
    seed: opts.seed,
    preset,
    weather,
    specialEvent,
    traffic,
    // 主车初始状态
    ego: {
      lane: Math.floor(preset.lanesPerSide / 2),      // 中间车道
      speed: Math.round(preset.speedLimit * 0.75),     // 初始 75% 限速
      posX: 0,
      posY: 0
    },
    // 场景元数据
    meta: {
      label: `${preset.name} · ${weather.name}${specialEvent ? ' · ' + specialEvent.label : ''}`,
      weather: opts.weather,
      density: opts.density,
      event: opts.event,
      lanesPerSide: preset.lanesPerSide,
      roadLength: preset.roadLength,
      laneWidth: preset.laneWidth,
      shoulderWidth: preset.shoulderWidth,
      speedLimit: preset.speedLimit
    }
  };
}

/** 生成周围交通车辆 */
function generateTraffic(preset, density, rand) {
  const vehicles = [];
  const totalLength = preset.roadLength;

  // 每侧车道根据密度填充车辆
  const vehiclesPerLane = Math.floor((totalLength / 80) * density); // 平均 80m 一辆车

  for (let side = 0; side < 2; side++) {
    const sideOffset = side === 0 ? 1 : -1; // 右侧 正y, 左侧 负y
    for (let lane = 0; lane < preset.lanesPerSide; lane++) {
      const laneY = sideOffset * (preset.shoulderWidth + lane * preset.laneWidth + preset.laneWidth / 2);
      let x = 60; // 从主车前方 60m 开始
      for (let i = 0; i < vehiclesPerLane; i++) {
        x += 60 + rand() * 120;
        if (x > totalLength - 40) break;
        const speedFactor = 0.55 + rand() * 0.4; // 0.55~0.95
        const isTruck = rand() < 0.15;            // 15% 概率是货车
        vehicles.push({
          id: `v_${side}_${lane}_${i}`,
          x,
          y: laneY,
          vx: preset.speedLimit * speedFactor,    // km/h
          lane,
          side,
          isTruck,
          color: pickVehicleColor(rand)
        });
      }
    }
  }
  return vehicles;
}

function pickVehicleColor(rand) {
  const colors = [0xffffff, 0x333333, 0x1a1a1a, 0xd13232, 0x1976d2, 0x2e7d32, 0xf5f5f5, 0x795548, 0x9c27b0];
  return colors[Math.floor(rand() * colors.length)];
}

/** 构建特殊事件 */
function buildEvent(event, preset, rand) {
  const triggerX = 200 + rand() * Math.min(400, preset.roadLength - 300);
  const egoSide = 0;
  const egoLane = Math.floor(preset.lanesPerSide / 2);
  const egoY = egoSide * (preset.shoulderWidth + egoLane * preset.laneWidth + preset.laneWidth / 2);

  switch (event.type) {
    case 'cutin':
      return { ...event, label: '前方车辆切入', triggerX, triggerY: egoY, triggerTime: 4.0, cutinFromLane: egoLane + 1 < preset.lanesPerSide ? egoLane + 1 : Math.max(0, egoLane - 1) };
    case 'brake':
      return { ...event, label: '前车急刹', triggerX, triggerY: egoY, triggerTime: 3.0, brakeDecel: 8 };
    case 'pedestrian':
      return { ...event, label: '行人横穿', triggerX, triggerY: egoY - 3, triggerTime: 5.0 };
    case 'obstacle':
      return { ...event, label: '路面障碍物', triggerX, triggerY: egoY, triggerTime: 0, obsSize: 1.5 };
    case 'construction':
      return { ...event, label: '施工围挡', triggerX, triggerY: egoY + preset.laneWidth, triggerTime: 0, length: 40 };
    default:
      return null;
  }
}

/** 种子随机数 */
function mulberry32(a) {
  return function() {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
