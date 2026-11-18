// autopilot.js - 自动驾驶控制与 ADAS
import { ADAS_EVENTS, EventBus } from './events.js';

/**
 * 自动驾驶系统：规则 + 简单控制算法
 *   ACC 自适应巡航
 *   LKA 车道保持
 *   AEB 自动紧急刹车
 *   LDW 车道偏离预警
 */
export class AutoPilot {
  constructor(vehicle, config = {}) {
    this.vehicle = vehicle;
    this.adas = {
      acc: config.acc !== false,
      lka: config.lka !== false,
      aeb: config.aeb !== false,
      ldw: config.ldw !== false
    };
    this.eventBus = new EventBus();

    // ACC 参数
    this.targetGap = 2.0;         // 秒，期望车距时间
    this.gainP = 0.6;             // 比例增益
    this.gainI = 0.15;            // 积分增益
    this.gainD = 0.35;            // 微分增益
    this.integralI = 0;
    this.prevError = 0;

    // LKA 参数
    this.laneWidth = 3.5;
    this.maxSteer = 0.3;
    this.yawRateDamping = 0.85;

    // 传感器模拟
    this.sensors = {
      forward: { range: 150, coneAngle: Math.PI / 4 },
      side: { range: 20 }
    };

    // 前方车辆信息（由 step 填充）
    this.leadingVehicle = null;    // { distance, relSpeed, x, lane }
    this.lateralTraffic = [];
    this.laneCenterOffset = 0;     // 横向偏离车道中心
  }

  setAdasEnabled(key, enabled) {
    if (this.adas.hasOwnProperty(key)) {
      this.adas[key] = enabled;
      if (!enabled) this.eventBus.emit('alert', { level: 'info', text: `${key.toUpperCase()} 已关闭` });
    }
  }

  /** 感知更新：从场景中找到相关车辆 */
  perceive(egoX, egoY, heading, trafficList) {
    this.leadingVehicle = null;
    this.lateralTraffic = [];

    // 找同车道正前方最近的车
    for (const v of trafficList) {
      const dx = v.x - egoX;
      if (dx > 0 && dx < this.sensors.forward.range) {
        // 判断车道（简化：横向偏移差 < laneWidth/2）
        const laneDx = Math.abs((v.laneY ?? v.y) - egoY);
        if (laneDx < this.laneWidth * 0.7) {
          if (!this.leadingVehicle || dx < this.leadingVehicle.distance) {
            this.leadingVehicle = {
              vehicle: v,
              distance: dx,
              relSpeed: (v.speedKmh - this.vehicle.speed * 3.6) / 3.6, // m/s 相对（负=前车慢）
              lane: v.lane
            };
          }
        }
      }
    }
  }

  /** ADAS 决策 + 执行控制量 */
  update(dt) {
    const v = this.vehicle;
    const controls = { throttle: 0.5, brake: 0, steering: 0 };
    const alerts = [];

    // ==== LDW 车道偏离预警 ====
    if (this.adas.ldw && v.gear === 'D') {
      const laneBoundary = this.laneWidth / 2 - 0.3;
      if (Math.abs(this.laneCenterOffset) > laneBoundary) {
        alerts.push({ level: 'warn', text: '⚠ 车道偏离！' });
      }
    }

    // ==== AEB 自动紧急刹车 ====
    let emergencyBrake = 0;
    let ttc = Infinity;
    if (this.adas.aeb && this.leadingVehicle) {
      const relVel = -this.leadingVehicle.relSpeed; // 接近为正
      if (relVel > 0.5) {
        ttc = this.leadingVehicle.distance / relVel;
        if (ttc < 1.0) {
          emergencyBrake = 1.0;
          alerts.push({ level: 'danger', text: '🚨 自动刹车！TTC ' + ttc.toFixed(1) + 's' });
        } else if (ttc < 2.5) {
          emergencyBrake = 0.4;
          alerts.push({ level: 'warn', text: '⚠ 碰撞风险：TTC ' + ttc.toFixed(1) + 's' });
        }
      }
    }

    // ==== ACC 自适应巡航 ====
    let targetSpeedKmh = this.vehicle.speedLimit;
    let gapControlAccel = 0;
    if (this.adas.acc) {
      if (this.leadingVehicle && this.leadingVehicle.distance < this.sensors.forward.range) {
        const desiredDist = this.targetGap * v.speed + 4; // 期望跟车距离
        const error = this.leadingVehicle.distance - desiredDist;
        const dError = (error - this.prevError) / Math.max(dt, 0.01);
        this.integralI = Math.max(-2, Math.min(2, this.integralI + error * dt));
        gapControlAccel = this.gainP * error + this.gainI * this.integralI + this.gainD * dError;
        this.prevError = error;
        // 限制加速/减速
        gapControlAccel = Math.max(-5, Math.min(2, gapControlAccel));
      } else {
        // 无前车 → 巡航
        const vErrorKmh = targetSpeedKmh - v.speed * 3.6;
        gapControlAccel = Math.max(-2, Math.min(1.5, vErrorKmh * 0.3));
      }
    } else {
      // ACC 关闭，保持简单巡航
      const vErrorKmh = targetSpeedKmh * 0.75 - v.speed * 3.6;
      gapControlAccel = vErrorKmh * 0.2;
    }

    // 刹车优先：如果 AEB 触发，覆盖 ACC
    let accelCmd = gapControlAccel;
    if (emergencyBrake > 0) accelCmd = -10 * emergencyBrake;

    if (accelCmd > 0) {
      controls.throttle = Math.min(1, accelCmd / 2.5);
      controls.brake = 0;
    } else {
      controls.throttle = 0;
      controls.brake = Math.min(1, -accelCmd / 10);
    }

    // ==== LKA 车道保持 ====
    if (this.adas.lka && v.gear === 'D' && v.speed > 3) {
      // 转向 PID：横向偏移 → 转向
      const steerP = -0.9;
      const steerD = -0.5;
      const steerCmd = steerP * this.laneCenterOffset + steerD * v.lateralV;
      // 叠加道路曲率（简化：假设直线）
      controls.steering = Math.max(-this.maxSteer, Math.min(this.maxSteer, steerCmd));
    }

    // 限速
    const currentKmh = v.speed * 3.6;
    if (currentKmh >= v.speedLimit) {
      controls.throttle = 0;
      controls.brake = Math.max(controls.brake, 0.2);
    }

    return { controls, alerts, ttc, leadingVehicle: this.leadingVehicle };
  }

  /** 手动控制输入 */
  applyManual(throttle, brake, steering) {
    return { throttle, brake, steering };
  }
}
