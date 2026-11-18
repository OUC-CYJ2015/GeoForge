// 简化车辆动力学：发动机扭矩曲线 + 自动换挡 + 自行车模型横向动力学
export class Vehicle {
  mass = 1500
  gearRatio = [3.6, 2.4, 1.6, 1.2, 0.9, 3.2]
  finalDrive = 3.6
  wheelRadius = 0.33
  maxTorque = 300
  maxRPM = 6500
  idleRPM = 800
  powerLoss = 0.92

  x = 0
  y = 0
  heading = 0
  speed = 0
  steering = 0
  lateralV = 0
  yawRate = 0

  rpm = 800
  gear: 'P' | 'R' | 'N' | 'D' = 'P'
  autoGear = 1
  throttle = 0
  brake = 0

  ax = 0
  ay = 0
  speedLimit: number

  constructor(config: { speedLimit?: number } = {}) {
    this.speedLimit = config.speedLimit ?? 120
  }

  private updateAutoGear(rpm: number) {
    if (this.gear !== 'D') return
    if (rpm > 5000 && this.autoGear < 5) this.autoGear++
    else if (rpm < 1800 && this.autoGear > 1) this.autoGear--
  }

  private calcTorque(): number {
    if (this.gear !== 'D' && this.gear !== 'R') return 0
    const rpm = Math.max(this.idleRPM, this.rpm)
    let curve: number
    if (rpm < 1500) curve = 0.3 + (0.7 * (rpm - this.idleRPM)) / (1500 - this.idleRPM)
    else if (rpm < 4500) curve = 1
    else curve = Math.max(0.3, 1 - (rpm - 4500) / 2000)

    const gearIdx = this.gear === 'D' ? this.autoGear - 1 : 6
    const gearEff = this.gearRatio[gearIdx] * this.finalDrive
    let torque = this.maxTorque * curve * this.throttle * gearEff * this.powerLoss
    if (this.gear === 'R') torque = -torque
    if (this.brake > 0) {
      torque -= Math.sign(this.speed || 1) * this.mass * 9.8 * this.wheelRadius * this.brake
    }
    return torque
  }

  step(dt: number, friction = 1) {
    const gearIdx = this.gear === 'D' ? this.autoGear - 1 : this.gear === 'R' ? 6 : -1
    if (gearIdx >= 0) {
      const wheelAng = this.speed / this.wheelRadius
      this.rpm = (Math.abs(wheelAng * this.gearRatio[gearIdx] * this.finalDrive) * 60) / (2 * Math.PI)
      this.rpm = Math.min(this.maxRPM, Math.max(this.rpm, this.idleRPM))
    } else {
      this.rpm = this.idleRPM + this.throttle * 800
    }

    this.updateAutoGear(this.rpm)

    const torque = this.calcTorque()
    const wheelForce = torque / this.wheelRadius
    const drag = 0.5 * 1.225 * 0.35 * 2.2 * this.speed * Math.abs(this.speed)
    const rolling = this.speed * 30

    this.ax = ((wheelForce - drag - rolling) / this.mass) * friction
    this.speed += this.ax * dt
    if (this.speed < 0) this.speed = 0

    const wheelbase = 2.8
    const steerLimit = 0.61
    const steer = Math.max(-steerLimit, Math.min(steerLimit, this.steering))
    const tanS = Math.tan(steer)

    this.yawRate = (this.speed / wheelbase) * tanS
    this.heading += this.yawRate * dt

    this.lateralV = this.speed * tanS * 0.5
    this.ay = this.speed * this.yawRate

    this.x += this.speed * dt
    this.y += this.lateralV * dt * Math.cos(this.heading)

    return {
      speedKmh: this.speed * 3.6,
      ax: this.ax,
      ay: this.ay,
      rpm: this.rpm,
      gear: this.gear,
      autoGear: this.autoGear,
    }
  }
}
