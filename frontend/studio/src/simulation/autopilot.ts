// L4 自动驾驶控制：ACC 自适应巡航 + LKA 车道保持 + AEB 自动紧急制动 + LDW 偏离预警
import type { Vehicle } from './vehicle'

export interface TrafficSample {
  x: number
  y: number
  laneY: number
  lane: number
  speedKmh: number
}

export interface DrivingAlert {
  level: 'info' | 'warn' | 'danger'
  text: string
}

export interface LeadingVehicle {
  distance: number
  /** m/s，负值表示正在接近 */
  relSpeed: number
  lane: number
}

export interface ControlOutput {
  controls: { throttle: number; brake: number; steering: number }
  alerts: DrivingAlert[]
  ttc: number
  leadingVehicle: LeadingVehicle | null
}

export class AutoPilot {
  vehicle: Vehicle
  adas = { acc: true, lka: true, aeb: true, ldw: true }

  targetGap = 2
  gainP = 0.6
  gainI = 0.15
  gainD = 0.35
  integralI = 0
  prevError = 0

  laneWidth = 3.5
  maxSteer = 0.3

  forwardRange = 150
  leadingVehicle: LeadingVehicle | null = null
  /** 相对本车道中心线的横向偏差（m） */
  laneCenterOffset = 0

  constructor(vehicle: Vehicle) {
    this.vehicle = vehicle
  }

  setAdasEnabled(key: keyof AutoPilot['adas'], enabled: boolean) {
    this.adas[key] = enabled
  }

  perceive(egoX: number, trafficList: TrafficSample[]) {
    this.leadingVehicle = null
    let best = Infinity
    for (const v of trafficList) {
      const dx = v.x - egoX
      if (dx > 0 && dx < this.forwardRange) {
        if (Math.abs(v.laneY - this.vehicle.y) < this.laneWidth * 0.7 && dx < best) {
          best = dx
          this.leadingVehicle = {
            distance: dx,
            relSpeed: (v.speedKmh - this.vehicle.speed * 3.6) / 3.6,
            lane: v.lane,
          }
        }
      }
    }
    return this.leadingVehicle
  }

  update(dt: number): ControlOutput {
    const v = this.vehicle
    const controls = { throttle: 0.5, brake: 0, steering: 0 }
    const alerts: DrivingAlert[] = []

    // ---- LDW 车道偏离预警 ----
    if (this.adas.ldw && Math.abs(this.laneCenterOffset) > this.laneWidth / 2 - 0.3) {
      alerts.push({ level: 'warn', text: `车道偏离 ${Math.abs(this.laneCenterOffset).toFixed(2)} m，LKA 正在纠正` })
    }

    // ---- AEB 自动紧急制动 ----
    let emergencyBrake = 0
    let ttc = Infinity
    if (this.adas.aeb && this.leadingVehicle) {
      const closing = -this.leadingVehicle.relSpeed
      if (closing > 0.5) {
        ttc = this.leadingVehicle.distance / closing
        if (ttc < 1) {
          emergencyBrake = 1
          alerts.push({ level: 'danger', text: `AEB 触发自动刹车 · TTC ${ttc.toFixed(1)} s` })
        } else if (ttc < 2.5) {
          emergencyBrake = 0.4
          alerts.push({ level: 'warn', text: `碰撞风险 · TTC ${ttc.toFixed(1)} s，自动减速` })
        }
      }
    }

    // ---- ACC 自适应巡航 ----
    let accelCmd = 0
    if (this.adas.acc) {
      if (this.leadingVehicle && this.leadingVehicle.distance < this.forwardRange) {
        const desiredDist = this.targetGap * v.speed + 4
        const error = this.leadingVehicle.distance - desiredDist
        const dError = (error - this.prevError) / Math.max(dt, 0.01)
        this.integralI = Math.max(-2, Math.min(2, this.integralI + error * dt))
        accelCmd = this.gainP * error + this.gainI * this.integralI + this.gainD * dError
        this.prevError = error
        accelCmd = Math.max(-5, Math.min(2, accelCmd))
      } else {
        const vErrorKmh = v.speedLimit - v.speed * 3.6
        accelCmd = Math.max(-2, Math.min(1.5, vErrorKmh * 0.3))
      }
    } else {
      const vErrorKmh = v.speedLimit * 0.75 - v.speed * 3.6
      accelCmd = vErrorKmh * 0.2
    }

    if (emergencyBrake > 0) accelCmd = -10 * emergencyBrake

    if (accelCmd > 0) {
      controls.throttle = Math.min(1, accelCmd / 2.5)
      controls.brake = 0
    } else {
      controls.throttle = 0
      controls.brake = Math.min(1, -accelCmd / 10)
    }

    // ---- LKA 车道保持 ----
    if (this.adas.lka && v.speed > 3) {
      const steerCmd = -0.06 * this.laneCenterOffset - 0.2 * v.lateralV
      controls.steering = Math.max(-this.maxSteer, Math.min(this.maxSteer, steerCmd))
    }

    // ---- 限速 ----
    if (v.speed * 3.6 >= v.speedLimit) {
      controls.throttle = 0
      controls.brake = Math.max(controls.brake, 0.2)
    }

    return { controls, alerts, ttc, leadingVehicle: this.leadingVehicle }
  }
}
