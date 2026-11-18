// safety-engine.js - 公路安全性评价引擎
// 实现策划文档 3.x 章节定义的 6 大维度指标计算
// 入参 SafetyInput、出参 SafetyReport（接口契约见 README.md §4）

import {
  DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS, SCENARIO_WEIGHTS,
  WEATHER_PENALTY, WEATHER_PARAMS, classifyLevel
} from './thresholds.js';

export class SafetyEngine {
  constructor(config = {}) {
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...(config.thresholds || {}) };
    this.weights = config.weights
      ? { ...DEFAULT_WEIGHTS, ...config.weights }
      : { ...DEFAULT_WEIGHTS };
    this.scenarioType = config.scenarioType || 'highway';
    this.weather = config.weather || 'clear';
    this.friction = config.friction
      ?? WEATHER_PARAMS[this.weather]?.friction ?? 1.0;
    this.visibility = config.visibility
      ?? WEATHER_PARAMS[this.weather]?.visibility ?? 5000;
  }

  /** 主入口：单工况评价 */
  evaluate(input) {
    const samples = input.samples || [];
    const events = input.events || [];
    const meta = input.scenarioMeta || this._inferMeta(samples, input);

    const result = {
      generatedAt: new Date().toISOString(),
      scenarioLabel: meta.label || `${meta.type || this.scenarioType} · ${meta.weather || this.weather}`,
      totalDuration: samples.length ? samples[samples.length - 1].t : 0,
      totalDistance: this._estimateDistance(samples),
      metaEstimated: input.scenarioMeta ? false : true,

      dimensions: {},
      safetyIndex: 0,
      safetyLevel: null,

      conflicts: [],
      adas: {
        aebInterveneCount: 0,
        aebMeanTTC: 0,
        crashAvoidRate: null,
        verdict: null
      },
      hotspots: [],

      chartData: {
        radar:     { indicator: [], value: [] },
        timeline:  [],
        box:       [],
        compliance: []
      },

      gradeBreakdown: { A: 0, B: 0, C: 0, D: 0, E: 0 }
    };

    if (!samples.length) {
      result.safetyIndex = 0;
      result.safetyLevel = classifyLevel(0);
      return result;
    }

    // 计算 6 大维度
    result.dimensions.ops_safe      = this._evalOpsSafe(samples, meta);
    result.dimensions.conflict_safe = this._evalConflictSafe(samples, events, meta);
    result.dimensions.car_follow    = this._evalCarFollow(samples, meta);
    result.dimensions.lane_safe     = this._evalLaneSafe(samples, meta);
    result.dimensions.env_safe      = this._evalEnvSafe(samples, meta);
    result.dimensions.adas_eff      = this._evalAdasEff(samples, events, meta);

    // 综合评分
    result.safetyIndex = this._weightedScore(result.dimensions);
    result.safetyLevel = classifyLevel(result.safetyIndex);

    // 冲突事件列表（从 conflict 维度详情提取）
    result.conflicts = this._extractConflicts(samples, events);

    // ADAS 报告
    result.adas = this._buildAdasReport(samples, events, result.dimensions.adas_eff);

    // 风险热点
    result.hotspots = this._findHotspots(samples, events, meta);

    // 图表数据
    result.chartData = this._buildChartData(samples, result, meta);

    return result;
  }

  /** 批量多工况对比 */
  evaluateBatch(inputs) {
    return inputs.map(input => ({
      scenario: input.scenarioLabel || input.scenarioMeta?.label || 'unnamed',
      report: this.evaluate(input)
    }));
  }

  // ====================================================================
  // 维度一：运行安全
  // ====================================================================
  _evalOpsSafe(samples, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 0;

    // 1. 超速率
    const exceedCount = samples.filter(s => s.speedKmh > (meta.speedLimit || 120) * T.speedExceedRatio).length;
    const exceedRate = samples.length ? exceedCount / samples.length : 0;
    const p1 = Math.min(30, exceedRate * 100 * 0.5);
    penalty += p1; maxPenalty += 30;
    details.push({ indicator: '超速率', value: +(exceedRate * 100).toFixed(2), unit: '%',
      threshold: `<${T.speedExceedRatio * 100 - 100}%`, penaltyAdd: +p1.toFixed(2) });

    // 2. 速度等级（均值/限速）
    const meanSpeed = this._mean(samples, 'speedKmh');
    const speedLimit = meta.speedLimit || 120;
    const speedRatio = meanSpeed / speedLimit;
    let p2 = 0;
    if (speedRatio > T.speedHeavyRatio) p2 = 25;
    else if (speedRatio > 1.0) p2 = 10;
    penalty += p2; maxPenalty += 25;
    details.push({ indicator: '平均速度比', value: +speedRatio.toFixed(3), unit: '',
      threshold: `≤${T.speedHeavyRatio}`, penaltyAdd: p2 });

    // 3. 急加速次数
    const accelEvents = this._countEvents(samples, 'ax', T.hardAccel, '>', T.accelEventGap, T.eventMinDuration);
    const p3 = Math.min(20, accelEvents * 3);
    penalty += p3; maxPenalty += 20;
    details.push({ indicator: '急加速次数', value: accelEvents, unit: '次',
      threshold: `≤0`, penaltyAdd: p3 });

    // 4. 急减速次数
    const brakeEvents = this._countEvents(samples, 'ax', T.hardBrake, '<', T.brakeEventGap, T.eventMinDuration);
    const p4 = Math.min(25, brakeEvents * 4);
    penalty += p4; maxPenalty += 25;
    details.push({ indicator: '急减速次数', value: brakeEvents, unit: '次',
      threshold: `≤0`, penaltyAdd: p4 });

    // 5. 速度变异系数
    const movingSamples = samples.filter(s => s.speedKmh > 20);
    let speedCOV = 0;
    if (movingSamples.length > 10) {
      const std = this._std(movingSamples, 'speedKmh');
      const mean = this._mean(movingSamples, 'speedKmh');
      speedCOV = mean > 0 ? std / mean : 0;
    }
    const p5 = speedCOV > T.speedCOVHigh ? 15 : 0;
    penalty += p5; maxPenalty += 15;
    details.push({ indicator: '速度变异系数', value: +speedCOV.toFixed(3), unit: '',
      threshold: `<${T.speedCOVHigh}`, penaltyAdd: p5 });

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details };
  }

  // ====================================================================
  // 维度二：冲突安全
  // ====================================================================
  _evalConflictSafe(samples, events, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 0;

    // 1. 最小 TTC
    const validTTCs = samples.filter(s => isFinite(s.ttc) && s.ttc > 0).map(s => s.ttc);
    const minTTC = validTTCs.length ? Math.min(...validTTCs) : Infinity;
    let p1 = 0;
    if (minTTC < T.ttcEmergency) p1 = 30;
    else if (minTTC < T.ttcCritical) p1 = 20;
    else if (minTTC < T.ttcConflict) p1 = 10;
    penalty += p1; maxPenalty += 30;
    details.push({ indicator: '最小 TTC', value: isFinite(minTTC) ? +minTTC.toFixed(2) : Infinity, unit: 's',
      threshold: `≥${T.ttcConflict}s`, penaltyAdd: p1 });

    // 2. 冲突次数（TTC < 3s 的独立事件）
    const conflictCount = this._countTTCConflicts(samples, T.ttcConflict);
    const p2 = Math.min(25, conflictCount * 5);
    penalty += p2; maxPenalty += 25;
    details.push({ indicator: '交通冲突次数', value: conflictCount, unit: '次',
      threshold: `≤0`, penaltyAdd: p2 });

    // 3. 最大制动强度
    const brakePhaseAX = samples.filter(s => s.brake > 0.3).map(s => s.ax);
    const maxBrake = brakePhaseAX.length ? Math.min(...brakePhaseAX) : 0;
    const p3 = maxBrake < T.brakeIntensity ? 15 : 0;
    penalty += p3; maxPenalty += 15;
    details.push({ indicator: '最大制动减速度', value: +maxBrake.toFixed(2), unit: 'm/s²',
      threshold: `≥${T.brakeIntensity}`, penaltyAdd: p3 });

    // 4. 行人事件额外扣分
    const pedCount = events.filter(e => /pedestrian|行人/.test(e.type || e.text)).length;
    const p4 = Math.min(30, pedCount * 15);
    penalty += p4; maxPenalty += 30;
    details.push({ indicator: '行人横穿事件', value: pedCount, unit: '次',
      threshold: `≤0`, penaltyAdd: p4 });

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details };
  }

  // ====================================================================
  // 维度三：跟车安全
  // ====================================================================
  _evalCarFollow(samples, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 0;

    // 只在有前车时计算
    const hasLeader = samples.filter(s => isFinite(s.frontDistance) && s.frontDistance > 0 && s.speedKmh > 5);
    if (!hasLeader.length) {
      return { penalty: 0, score: 100, details: [{
        indicator: '跟车指标', value: null, unit: '', threshold: 'N/A', penaltyAdd: 0
      }] };
    }

    // THW
    const THWs = hasLeader.map(s => s.frontDistance / (s.speedKmh / 3.6));
    const meanTHW = this._meanRaw(THWs);

    let p1 = 0;
    if (meanTHW < 1.0) p1 = 20;
    else if (meanTHW < 2.0) p1 = 10;
    penalty += p1; maxPenalty += 20;
    details.push({ indicator: '平均车头时距 THW', value: +meanTHW.toFixed(2), unit: 's',
      threshold: `≥${T.thwSafe}s`, penaltyAdd: p1 });

    // THW 违规率
    const violRate = THWs.filter(t => t < T.thwViolation).length / THWs.length;
    const p2 = Math.min(40, violRate * 100 * 0.8);
    penalty += p2; maxPenalty += 40;
    details.push({ indicator: 'THW 违规占比', value: +(violRate * 100).toFixed(2), unit: '%',
      threshold: `≤0%`, penaltyAdd: +p2.toFixed(2) });

    // 最小间距
    const minDist = Math.min(...hasLeader.map(s => s.frontDistance));
    let p3 = 0;
    if (minDist < T.distanceCritical) p3 = 25;
    else if (minDist < T.distanceNear) p3 = 10;
    penalty += p3; maxPenalty += 25;
    details.push({ indicator: '最小跟车距离', value: +minDist.toFixed(1), unit: 'm',
      threshold: `≥${T.distanceNear}m`, penaltyAdd: p3 });

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details };
  }

  // ====================================================================
  // 维度四：车道安全
  // ====================================================================
  _evalLaneSafe(samples, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 0;
    const laneWidth = meta.laneWidth || 3.5;

    // 优先用 laneOffset，降级：用 ay 积分
    const offsets = samples.map(s => {
      if (typeof s.laneOffset === 'number') return s.laneOffset;
      return null; // 降级跳过
    });
    const valid = offsets.filter(v => v !== null);

    if (!valid.length) {
      // 完全降级：仅基于方向盘突变
      const steerJerk = this._countSteeringJerk(samples);
      const p = Math.min(30, steerJerk * 2);
      penalty += p; maxPenalty += 30;
      details.push({ indicator: '方向盘突变次数(降级)', value: steerJerk, unit: '次',
        threshold: '≤0', penaltyAdd: p });
      return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details, degraded: true };
    }

    // 1. 车道偏离次数
    const departEvents = this._countEventsByThreshold(valid, laneWidth * T.laneDepartRatio);
    const p1 = Math.min(25, departEvents * 5);
    penalty += p1; maxPenalty += 25;
    details.push({ indicator: '车道偏离次数', value: departEvents, unit: '次',
      threshold: `≤0 (偏移>${(T.laneDepartRatio * 100).toFixed(0)}车道)`, penaltyAdd: p1 });

    // 2. 最大横向偏移
    const maxOff = Math.max(...valid.map(Math.abs));
    const p2 = maxOff > 1.0 ? 15 : 0;
    penalty += p2; maxPenalty += 15;
    details.push({ indicator: '最大横向偏移', value: +maxOff.toFixed(2), unit: 'm',
      threshold: '<1.0m', penaltyAdd: p2 });

    // 3. 横摆方差
    const yawRates = samples.map(s => s.yawRate).filter(v => typeof v === 'number');
    let p3 = 0;
    if (yawRates.length > 10) {
      const vr = this._variance(yawRates);
      p3 = vr > T.yawRateVarHigh ? 10 : 0;
      details.push({ indicator: '横摆角速度方差', value: +vr.toFixed(4), unit: '(rad/s)²',
        threshold: `<${T.yawRateVarHigh}`, penaltyAdd: p3 });
    }
    penalty += p3; maxPenalty += 10;

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details };
  }

  // ====================================================================
  // 维度五：环境安全
  // ====================================================================
  _evalEnvSafe(samples, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 100;

    // 1. 天气基础惩罚
    const weatherKey = meta.weather || this.weather;
    const wp = WEATHER_PENALTY[weatherKey] ?? 0;
    penalty += wp;
    details.push({ indicator: '天气基础惩罚', value: wp, unit: '',
      threshold: '0 (clear)', penaltyAdd: wp });

    // 2. 摩擦系数符合性
    const g = 9.8;
    const nonCompliant = samples.filter(s =>
      Math.abs(s.ax) > T.frictionSafety * this.friction * g && s.speedKmh > 10
    );
    const complRate = samples.length ? 1 - nonCompliant.length / samples.length : 1;
    const p2 = Math.min(25, (1 - complRate) * 100 * 0.5);
    penalty += p2;
    details.push({ indicator: '摩擦系数符合性', value: +(complRate * 100).toFixed(2), unit: '%',
      threshold: `≥95%`, penaltyAdd: +p2.toFixed(2) });

    // 3. 能见度符合性（速度 ≤ 能见度 × 0.72）
    const safeSpeedByVis = this.visibility * 3.6 / 5; // 简化规则
    const visViolations = samples.filter(s => s.speedKmh > safeSpeedByVis);
    const visRate = samples.length ? 1 - visViolations.length / samples.length : 1;
    const p3 = Math.min(25, (1 - visRate) * 100 * 0.8);
    penalty += p3;
    details.push({ indicator: '能见度速度符合性', value: +(visRate * 100).toFixed(2), unit: '%',
      threshold: `≥95%`, penaltyAdd: +p3.toFixed(2) });

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details };
  }

  // ====================================================================
  // 维度六：ADAS 效能
  // ====================================================================
  _evalAdasEff(samples, events, meta) {
    const T = this.thresholds;
    const details = [];
    let penalty = 0;
    let maxPenalty = 30;

    const aebEvents = events.filter(e => /aeb_triggered|AEB|自动刹车/.test(e.type || e.text));
    const aebCount = aebEvents.length;

    // 找 AEB 触发时刻对应的 TTC（取触发前 1s 内的最小 TTC）
    const aebTTCs = [];
    for (const ae of aebEvents) {
      const window = samples.filter(s => Math.abs(s.t - ae.ts) < 1.0 && isFinite(s.ttc));
      if (window.length) aebTTCs.push(Math.min(...window.map(s => s.ttc)));
    }
    const aebMeanTTC = aebTTCs.length ? this._meanRaw(aebTTCs) : 0;

    // 1. AEB 过早介入（平均 TTC > 1s）→ 浪费通行效率
    let p1 = 0;
    if (aebCount > 0 && aebMeanTTC > 1.0) p1 = 5;
    penalty += p1;
    details.push({ indicator: 'AEB 介入时机效率', value: +aebMeanTTC.toFixed(2), unit: 's',
      threshold: aebCount ? '≤1.0s' : 'N/A (无AEB)', penaltyAdd: p1 });

    // 2. 粗略评估碰撞避免率：最小 TTC 是否被 AEB 提升
    const conflictSev = this.dimensions?.conflict_safe?.penalty || 0; // 若有（批量后置）
    // 简化判定：有行人事件且 AEB 介入 → 视为避免
    const pedEvents = events.filter(e => /pedestrian/.test(e.type || e.text));
    let avoidRate = null;
    if (pedEvents.length && aebCount) avoidRate = Math.min(1, aebCount / pedEvents.length);
    else if (!pedEvents.length && !aebCount) avoidRate = 1.0;

    let p2 = 0;
    if (avoidRate !== null) {
      if (avoidRate < 0.6) p2 = 15;
      else if (avoidRate < 0.9) p2 = 5;
    }
    penalty += p2;
    details.push({ indicator: '碰撞避免率', value: avoidRate === null ? null : +(avoidRate * 100).toFixed(0), unit: '%',
      threshold: '≥90%', penaltyAdd: p2 });

    // 3. ADAS 开关历史影响（若提供）
    let p3 = 0;
    const verdict = this._adasVerdict(aebCount, avoidRate, conflictSev);
    penalty += p3;
    details.push({ indicator: 'ADAS 综合效能', value: verdict, unit: '',
      threshold: '有效', penaltyAdd: p3 });

    return { penalty: +penalty.toFixed(2), score: +Math.max(0, 100 - penalty).toFixed(2), details, aebCount, aebMeanTTC, avoidRate, verdict };
  }

  _adasVerdict(aebCount, avoidRate, conflictPenalty) {
    if (aebCount === 0 && conflictPenalty < 15) return '无介入·正常';
    if (aebCount === 0 && conflictPenalty >= 15) return '存在冲突·未介入';
    if (avoidRate !== null && avoidRate >= 0.9) return '有效';
    if (avoidRate !== null && avoidRate >= 0.6) return '一般';
    return '无效';
  }

  // ====================================================================
  // 综合加权评分
  // ====================================================================
  _weightedScore(dimensions) {
    let score = 0;
    let totalW = 0;
    for (const [key, w] of Object.entries(this.weights)) {
      const d = dimensions[key];
      if (!d) continue;
      score += (d.score || 0) * w;
      totalW += w;
    }
    return totalW ? +(score / totalW).toFixed(2) : 0;
  }

  // ====================================================================
  // 图表数据构建
  // ====================================================================
  _buildChartData(samples, result, meta) {
    const dimScores = Object.values(result.dimensions).map(d => d.score);
    const dimNames = ['运行安全', '冲突安全', '跟车安全', '车道安全', '环境安全', 'ADAS效能'];

    // 雷达
    const radar = {
      indicator: dimNames.map(n => ({ name: n, max: 100 })),
      value: dimScores
    };

    // 风险时序（20 个时间桶）
    const timeline = [];
    if (samples.length) {
      const tStart = samples[0].t;
      const tEnd = samples[samples.length - 1].t;
      const bins = 20;
      const binW = (tEnd - tStart) / bins || 1;
      for (let i = 0; i < bins; i++) {
        const tMid = tStart + (i + 0.5) * binW;
        const bucket = samples.filter(s => s.t >= tStart + i * binW && s.t < tStart + (i + 1) * binW);
        if (!bucket.length) continue;
        const minTTC = Math.min(...bucket.map(s => isFinite(s.ttc) ? s.ttc : 10));
        const risk = Math.min(1, 2 / Math.max(0.5, minTTC)) + 0.3 * Math.max(0, -this._mean(bucket, 'ax') / 10);
        timeline.push({ t: +tMid.toFixed(1), risk: +Math.min(1, risk).toFixed(3),
          level: risk > 0.6 ? 'danger' : risk > 0.3 ? 'warn' : 'safe' });
      }
    }

    // 合规性仪表盘
    const speedExceed = samples.filter(s => s.speedKmh > (meta.speedLimit || 120) * this.thresholds.speedExceedRatio).length;
    const brakeHard = samples.filter(s => s.ax < this.thresholds.hardBrake).length;
    const compl = [
      { indicator: '速度合规',      compliant: samples.length - speedExceed, total: samples.length },
      { indicator: '制动平顺',      compliant: samples.length - brakeHard, total: samples.length },
      { indicator: '摩擦利用合规',  compliant: 0, total: 0 },    // 由 env_safe 维度计算
      { indicator: '能见度速度合规', compliant: 0, total: 0 }
    ];
    const env = result.dimensions.env_safe?.details || [];
    if (env.length >= 2) {
      compl[2].compliant = Math.round(env[1].value * samples.length / 100);
      compl[2].total = samples.length;
      compl[3].compliant = Math.round(env[2].value * samples.length / 100);
      compl[3].total = samples.length;
    }

    return { radar, timeline, box: [], compliance: compl };
  }

  _extractConflicts(samples, events) {
    const conflicts = [];
    let inConflict = false; let conflictStart = 0; let minTTCInEvent = Infinity;
    for (const s of samples) {
      const ttc = isFinite(s.ttc) ? s.ttc : 100;
      if (!inConflict && ttc < this.thresholds.ttcConflict) {
        inConflict = true; conflictStart = s.t; minTTCInEvent = ttc;
      } else if (inConflict && ttc < this.thresholds.ttcConflict) {
        minTTCInEvent = Math.min(minTTCInEvent, ttc);
      } else if (inConflict && ttc >= this.thresholds.ttcConflict) {
        const sev = minTTCInEvent < 0.5 ? 'critical' : minTTCInEvent < 1.0 ? 'serious' : minTTCInEvent < 2.0 ? 'moderate' : 'minor';
        conflicts.push({ t: +conflictStart.toFixed(2), ttc: +minTTCInEvent.toFixed(2), severity: sev, triggerType: 'ttc' });
        inConflict = false;
      }
    }
    return conflicts;
  }

  _buildAdasReport(samples, events, adasDim) {
    return {
      aebInterveneCount: adasDim?.aebCount ?? 0,
      aebMeanTTC:        adasDim?.aebMeanTTC ?? 0,
      crashAvoidRate:    adasDim?.avoidRate ?? null,
      verdict:           adasDim?.verdict ?? 'N/A'
    };
  }

  _findHotspots(samples, events, meta) {
    const hotspots = [];
    // 以 TTC 最小前 3 个位置为热点
    const withTTC = samples.filter(s => isFinite(s.ttc) && s.ttc > 0).map(s => ({ t: s.t, x: s.t * (s.speedKmh / 3.6), ttc: s.ttc }));
    withTTC.sort((a, b) => a.ttc - b.ttc);
    for (let i = 0; i < Math.min(3, withTTC.length); i++) {
      const h = withTTC[i];
      hotspots.push({
        posT: +h.t.toFixed(2),
        posX: +h.x.toFixed(1),
        riskType: h.ttc < 1.0 ? '严重碰撞风险' : '一般交通冲突',
        riskValue: +(1 / Math.max(0.1, h.ttc)).toFixed(2),
        recommendation: h.ttc < 1.0
          ? '建议优化线形或增设预警标志'
          : '保持关注，验证 ADAS 响应'
      });
    }
    return hotspots;
  }

  _estimateDistance(samples) {
    if (samples.length < 2) return 0;
    let dist = 0;
    for (let i = 1; i < samples.length; i++) {
      const dt = samples[i].t - samples[i - 1].t;
      const vKmh = (samples[i].speedKmh + samples[i - 1].speedKmh) / 2;
      dist += (vKmh / 3.6) * dt;
    }
    return +dist.toFixed(1);
  }

  _inferMeta(samples, input) {
    if (!samples.length) return { type: this.scenarioType, weather: this.weather, label: 'unknown', laneWidth: 3.5, speedLimit: 120 };
    const modes = {};
    for (const s of samples) {
      if (s.speedLimit) modes[s.speedLimit] = (modes[s.speedLimit] || 0) + 1;
    }
    const speedLimit = Number(Object.entries(modes).sort((a, b) => b[1] - a[1])[0]?.[0] || 120);
    return {
      label: `${this.scenarioType} · ${this.weather}`,
      type: this.scenarioType,
      weather: this.weather,
      laneWidth: 3.5,
      speedLimit
    };
  }

  // ---- 工具函数 ----
  _mean(arr, key) {
    const v = arr.map(x => x[key]).filter(v => typeof v === 'number' && isFinite(v));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
  }
  _meanRaw(v) { return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; }
  _std(arr, key) {
    const m = this._mean(arr, key);
    const v = arr.map(x => x[key]).filter(x => typeof x === 'number');
    return v.length ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) : 0;
  }
  _variance(v) {
    const m = this._meanRaw(v);
    return v.length ? v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length : 0;
  }

  _countEvents(samples, key, threshold, cmp, minGap, minDur) {
    let count = 0, inEvent = false, eventStart = 0;
    for (const s of samples) {
      const v = s[key];
      const hit = cmp === '>' ? v > threshold : v < threshold;
      if (hit && !inEvent) { inEvent = true; eventStart = s.t; }
      else if (!hit && inEvent) {
        const dur = s.t - eventStart;
        if (dur >= minDur) count++;
        inEvent = false;
      }
    }
    return count;
  }

  _countTTCConflicts(samples, ttcThreshold) {
    let count = 0, inConflict = false;
    for (const s of samples) {
      const ttc = isFinite(s.ttc) ? s.ttc : 100;
      if (ttc < ttcThreshold && !inConflict) { inConflict = true; count++; }
      else if (ttc >= ttcThreshold * 1.5) inConflict = false;
    }
    return count;
  }

  _countEventsByThreshold(arr, threshold) {
    let count = 0, inEvent = false;
    for (const v of arr) {
      if (Math.abs(v) > threshold && !inEvent) { inEvent = true; count++; }
      else if (Math.abs(v) <= threshold * 0.5) inEvent = false;
    }
    return count;
  }

  _countSteeringJerk(samples) {
    let count = 0;
    for (let i = 1; i < samples.length; i++) {
      const delta = Math.abs((samples[i].steeringDeg || 0) - (samples[i - 1].steeringDeg || 0));
      if (delta > 20) count++;
    }
    return count;
  }
}
