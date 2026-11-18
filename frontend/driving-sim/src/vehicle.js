// vehicle.js - 简化车辆动力学 + 主车状态
// 四分之一车辆模型 + 档位 + 油门/刹车逻辑

export class Vehicle {
  constructor(config = {}) {
    // 物理参数
    this.mass = config.mass ?? 1500;           // kg
    this.gearRatio = config.gearRatio ?? [3.6, 2.4, 1.6, 1.2, 0.9, 3.2]; // 6 前 + 1 倒
    this.finalDrive = 3.6;
    this.wheelRadius = 0.33;                   // m
    this.maxTorque = 300;                      // N·m
    this.maxRPM = 6500;
    this.idleRPM = 800;
    this.powerLoss = 0.92;                     // 传动效率

    // 运动状态
    this.x = 0;              // 位置 m
    this.y = 0;              // 车道横向位置 m
    this.heading = 0;        // 航向 rad（0 = 直走）
    this.speed = 0;          // m/s（前进为正）
    this.steering = 0;       // 方向盘角度 rad（右为正）
    this.lateralV = 0;       // 横向速度 m/s
    this.yawRate = 0;        // 横摆角速度 rad/s

    // 动力系统
    this.rpm = this.idleRPM;
    this.gear = 'P';         // P/R/N/D
    this.autoGear = 1;       // 自动档位 1-6
    this.throttle = 0;       // 0-1
    this.brake = 0;          // 0-1

    // 输出加速度
    this.ax = 0;             // 纵向 m/s²
    this.ay = 0;             // 横向 m/s²

    // 限速
    this.speedLimit = config.speedLimit ?? 120; // km/h
  }

  /** 设置档位 */
  setGear(g) {
    if (['P', 'R', 'N', 'D'].includes(g)) this.gear = g;
  }

  /** 自动换档逻辑 */
  _updateAutoGear(rpm) {
    if (this.gear !== 'D') return;
    // 简单升档：转速 > 5000 升；降档：转速 < 2000 降
    if (rpm > 5000 && this.autoGear < 5) this.autoGear++;
    else if (rpm < 1800 && this.autoGear > 1) this.autoGear--;
  }

  /** 计算当前驱动力 */
  _calcTorque() {
    if (this.gear !== 'D' && this.gear !== 'R') return 0;
    const rpm = Math.max(this.idleRPM, this.rpm);
    // 简化发动机扭矩曲线（梯形）：800-1500 上升，1500-4500 平稳，4500-6500 下降
    let tCurve;
    if (rpm < 1500) tCurve = 0.3 + 0.7 * (rpm - this.idleRPM) / (1500 - this.idleRPM);
    else if (rpm < 4500) tCurve = 1.0;
    else tCurve = Math.max(0.3, 1.0 - (rpm - 4500) / 2000);

    const gearIdx = this.gear === 'D' ? this.autoGear - 1 : 6; // R 用最后一档
    const gearEff = this.gearRatio[gearIdx] * this.finalDrive;
    let torque = this.maxTorque * tCurve * this.throttle * gearEff * this.powerLoss;
    if (this.gear === 'R') torque = -torque;

    // 刹车力矩（最大减速度约 1g）
    if (this.brake > 0) {
      torque -= Math.sign(this.speed || 1) * this.mass * 9.8 * this.wheelRadius * this.brake;
    }
    return torque;
  }

  /** 更新车辆一帧 */
  step(dt, friction = 1.0) {
    // 计算转速（当前速度 → 轮速 → 发动机转速）
    const gearIdx = this.gear === 'D' ? this.autoGear - 1 : (this.gear === 'R' ? 6 : -1);
    if (gearIdx >= 0) {
      const wheelAng = this.speed / this.wheelRadius;      // rad/s
      this.rpm = Math.abs(wheelAng * this.gearRatio[gearIdx] * this.finalDrive) * 60 / (2 * Math.PI);
      this.rpm = Math.min(this.rpm, this.maxRPM);
      this.rpm = Math.max(this.rpm, this.idleRPM);
    } else {
      this.rpm = this.idleRPM + this.throttle * 800;
    }

    this._updateAutoGear(this.rpm);

    // 纵向力 → 加速度
    const torque = this._calcTorque();
    const wheelForce = torque / this.wheelRadius;
    const drag = 0.5 * 1.225 * 0.35 * 2.2 * this.speed * Math.abs(this.speed); // 空气阻力
    const rolling = this.speed * 30;                                           // 滚动阻力

    this.ax = (wheelForce - drag - rolling) / this.mass * friction;
    this.speed += this.ax * dt;
    if (this.speed < 0) this.speed = 0;

    // 横向动力学（简化自行车模型）
    const wheelbase = 2.8;
    const steerLimit = 0.61; // ≈ 35°
    const steer = Math.max(-steerLimit, Math.min(steerLimit, this.steering));
    const tanS = Math.tan(steer);

    // 横摆角速度
    this.yawRate = (this.speed / wheelbase) * tanS;
    this.heading += this.yawRate * dt;

    // 横向速度（简化）
    this.lateralV = this.speed * tanS * 0.5;
    this.ay = this.speed * this.yawRate / Math.max(0.1, wheelbase) * wheelbase; // 简化
    this.ay = this.speed * this.yawRate;

    // 位置积分（沿道路方向）
    this.x += this.speed * dt;
    this.y += this.lateralV * dt * Math.cos(this.heading); // 沿车道横向偏移

    // 最大横向偏移限制（出界）
    return { speedKmh: this.speed * 3.6, ax: this.ax, ay: this.ay, rpm: this.rpm, gear: this.gear, autoGear: this.autoGear };
  }

  /** 瞬时油耗（L/100km）— 简化模型 */
  instantaneousFuelConsumption() {
    if (this.gear !== 'D') return 0;
    // 基础油耗 + 油门相关 + 转速相关
    const base = 6.0;
    const throttleFactor = 12 * this.throttle;
    const rpmFactor = 4 * (this.rpm / this.maxRPM);
    const speedFactor = 0.02 * Math.abs(this.speed); // 高速风阻
    let fc = base + throttleFactor + rpmFactor + speedFactor;
    if (this.speed < 0.5) fc = 0.8; // 怠速
    return fc;
  }
}
