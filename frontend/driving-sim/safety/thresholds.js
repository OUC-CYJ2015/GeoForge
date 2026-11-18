// thresholds.js - 评价阈值 & 权重 & 天气惩罚配置
// 所有数值参数集中管理，避免散落在引擎实现中难以调参

// ---- 基础阈值 ----
export const DEFAULT_THRESHOLDS = {
  hardAccel:        3.0,    // m/s²，> 此值算急加速
  hardBrake:       -4.0,    // m/s²，< 此值算急减速
  brakeIntensity:  -7.0,    // m/s²，重型制动
  ttcConflict:      3.0,    // s，< 此值算交通冲突
  ttcCritical:      1.0,    // s，< 此值算严重冲突
  ttcEmergency:     0.5,    // s，< 此值算紧急
  thwViolation:     1.0,    // s，< 此值算跟车违规
  thwSafe:          2.5,    // s，> 此值算安全跟车
  distanceCritical: 5.0,    // m，< 此值极危险
  distanceNear:     10.0,   // m，< 此值近距
  speedExceedRatio: 1.05,   // 超过限速 5% 算超速
  speedHeavyRatio:   1.15,   // 超过限速 15% 算严重超速
  laneDepartRatio:   0.5,   // 横向偏移 > 半车道算偏离
  yawRateVarHigh:    0.05,  // (rad/s)²，横摆方差阈值
  brakeEventGap:     2.0,   // s，制动事件间最小间隔
  accelEventGap:     2.0,   // s，加速事件间最小间隔
  eventMinDuration:  0.3,   // s，事件最短持续
  frictionSafety:    0.8,   // 摩擦系数利用上限 80%
  speedCOVHigh:      0.3    // 变异系数 > 0.3 算不稳定
};

// ---- 天气惩罚 ----
export const WEATHER_PENALTY = {
  clear:  0,
  cloudy: 3,
  rain:   8,
  night:  10,
  fog:    15
};

// 天气 → 摩擦系数 / 能见度
export const WEATHER_PARAMS = {
  clear:  { friction: 1.00, visibility: 5000 },
  cloudy: { friction: 0.95, visibility: 3000 },
  rain:   { friction: 0.60, visibility: 1200 },
  night:  { friction: 0.85, visibility: 400 },
  fog:    { friction: 0.50, visibility: 80 }
};

// ---- 场景权重模板 ----
export const SCENARIO_WEIGHTS = {
  highway: {
    ops_safe: 0.20, conflict_safe: 0.30, car_follow: 0.15,
    lane_safe: 0.10, env_safe: 0.10, adas_eff: 0.15
  },
  urban: {
    ops_safe: 0.15, conflict_safe: 0.25, car_follow: 0.15,
    lane_safe: 0.15, env_safe: 0.10, adas_eff: 0.20
  },
  rural: {
    ops_safe: 0.20, conflict_safe: 0.20, car_follow: 0.15,
    lane_safe: 0.15, env_safe: 0.15, adas_eff: 0.15
  },
  intersection: {
    ops_safe: 0.10, conflict_safe: 0.30, car_follow: 0.10,
    lane_safe: 0.15, env_safe: 0.15, adas_eff: 0.20
  }
};

export const DEFAULT_WEIGHTS = SCENARIO_WEIGHTS.highway;

// ---- 安全等级划分 ----
export const SAFETY_LEVELS = [
  { min: 90, label: 'A 优秀',  tone: 'ok',    desc: '线形与运行均安全' },
  { min: 75, label: 'B 良好',  tone: 'ok',    desc: '整体安全，存在可容忍一般风险点' },
  { min: 60, label: 'C 一般',  tone: 'warn',  desc: '存在需整改的安全隐患' },
  { min: 40, label: 'D 危险',  tone: 'danger',desc: '存在显著事故风险' },
  { min:  0, label: 'E 极危险',tone: 'danger',desc: '运行条件恶劣，极易发生事故' }
];

export function classifyLevel(index) {
  for (const lv of SAFETY_LEVELS) {
    if (index >= lv.min) return { grade: lv.label.charAt(0), ...lv };
  }
  return SAFETY_LEVELS[SAFETY_LEVELS.length - 1];
}
