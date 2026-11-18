// 仿真引擎：固定步长推进车辆动力学/自动驾驶，聚合真实运行指标
import type { SimMetric } from '@/types'
import { DrivingScene } from './scene'
import { Vehicle } from './vehicle'
import { AutoPilot } from './autopilot'
import { buildScenarioSpec, type ScenarioSpec } from './scenario'

export type EngineLogLevel = 'info' | 'warn' | 'error' | 'ok'

export interface SimFrame {
  t: number
  speedKmh: number
  ax: number
  ay: number
  ttc: number
  frontDistance: number
  laneOffsetCm: number
  progress: number
  distanceM: number
}

export interface SimResult {
  metrics: SimMetric
  collision: boolean
  takeover: boolean
  durationSec: number
  distanceM: number
}

interface Sample {
  t: number
  speedKmh: number
  ax: number
  ay: number
  ttc: number
  frontDistance: number
  laneOffset: number
}

const PHYSICS_STEP = 1 / 60

function mean(arr: number[]): number {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0
}

export class SimulationEngine {
  timeScale = 4

  onFrame: ((frame: SimFrame) => void) | null = null
  onLog: ((level: EngineLogLevel, text: string) => void) | null = null
  onAlert: ((level: 'warn' | 'error', text: string) => void) | null = null
  onFinish: ((result: SimResult) => void) | null = null

  private scene: DrivingScene
  private spec: ScenarioSpec | null = null
  private vehicle: Vehicle | null = null
  private autopilot: AutoPilot | null = null

  private raf = 0
  private lastNow = 0
  private running = false
  private finished = false

  private t = 0
  private distance = 0
  private brakeCount = 0
  private prevBrake = false
  private lastBrakeT = -99
  private samples: Sample[] = []
  private stepCount = 0
  private milestones = new Set<number>()
  private alertCooldowns = new Map<string, number>()

  private frame: SimFrame = {
    t: 0, speedKmh: 0, ax: 0, ay: 0, ttc: Infinity,
    frontDistance: Infinity, laneOffsetCm: 0, progress: 0, distanceM: 0,
  }

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new DrivingScene(canvas)
    this.lastNow = performance.now()
    this.raf = requestAnimationFrame(this.loop)
  }

  get isRunning() {
    return this.running
  }

  get isFinished() {
    return this.finished
  }

  get viewLabel() {
    return this.scene.viewLabel
  }

  load(spec: ScenarioSpec) {
    this.spec = spec
    this.vehicle = new Vehicle({ speedLimit: spec.speedLimitKmh })
    this.vehicle.gear = 'D'
    this.vehicle.y = spec.egoLaneY
    this.autopilot = new AutoPilot(this.vehicle)
    this.autopilot.laneWidth = spec.preset.laneWidth

    this.t = 0
    this.distance = 0
    this.brakeCount = 0
    this.prevBrake = false
    this.lastBrakeT = -99
    this.samples = []
    this.stepCount = 0
    this.milestones.clear()
    this.alertCooldowns.clear()
    this.running = false
    this.finished = false

    this.scene.build(spec)
    this.frame = {
      t: 0, speedKmh: 0, ax: 0, ay: 0, ttc: Infinity,
      frontDistance: Infinity, laneOffsetCm: 0, progress: 0, distanceM: 0,
    }
    this.onFrame?.(this.frame)
  }

  /** 便捷入口：按业务工况直接装载并开始 */
  run(spec: ScenarioSpec) {
    this.load(spec)
    this.start()
  }

  loadFromScenario(scenario: Parameters<typeof buildScenarioSpec>[0]) {
    this.load(buildScenarioSpec(scenario))
  }
  start() {
    if (!this.spec || !this.vehicle) return
    if (this.finished) {
      this.load(this.spec)
    }
    this.running = true
  }

  pause() {
    this.running = false
  }

  resume() {
    if (!this.finished) this.running = true
  }

  reset() {
    if (this.spec) this.load(this.spec)
  }

  switchView() {
    return this.scene.switchView()
  }

  resize() {
    this.scene.resize()
  }

  dispose() {
    cancelAnimationFrame(this.raf)
    this.scene.dispose()
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop)
    const wall = Math.min((now - this.lastNow) / 1000, 0.12)
    this.lastNow = now

    if (this.running && this.vehicle) {
      let remaining = wall * this.timeScale
      let steps = 0
      while (remaining > 1e-4 && steps < 40) {
        const dt = Math.min(PHYSICS_STEP, remaining)
        this.step(dt)
        remaining -= dt
        steps++
        if (this.finished) break
      }
      this.onFrame?.(this.frame)
    }

    this.scene.updateCamera()
    this.scene.render()
  }

  private step(dt: number) {
    const spec = this.spec
    const v = this.vehicle
    const at = this.autopilot
    if (!spec || !v || !at || this.finished) return

    this.t += dt
    v.gear = 'D'
    at.laneCenterOffset = v.y - spec.egoLaneY

    at.perceive(v.x, spec.traffic.map((t) => ({ x: t.x, y: t.y, laneY: t.y, lane: t.lane, speedKmh: t.speedKmh })))
    const out = at.update(dt)
    v.throttle = out.controls.throttle
    v.brake = out.controls.brake
    v.steering = out.controls.steering

    const o = v.step(dt, spec.weather.friction)

    for (const t of spec.traffic) {
      const dir = t.side === 0 ? 1 : -1
      t.x += dir * (t.speedKmh / 3.6) * dt
    }

    this.scene.setEgoPose(v.x, v.y, v.heading)
    this.scene.syncTraffic()
    this.scene.updateEvents(dt)

    this.distance += v.speed * dt
    this.stepCount++

    const leader = at.leadingVehicle
    const ttc = leader && leader.relSpeed < 0 && leader.distance > 0
      ? leader.distance / -leader.relSpeed
      : Infinity
    const laneOffset = v.y - spec.egoLaneY

    if (this.stepCount % 2 === 0) {
      this.samples.push({
        t: this.t,
        speedKmh: o.speedKmh,
        ax: o.ax,
        ay: o.ay,
        ttc,
        frontDistance: leader ? leader.distance : Infinity,
        laneOffset,
      })
    }

    const braking = v.brake > 0.15 && v.speed > 1
    if (braking && !this.prevBrake && this.t - this.lastBrakeT > 2.5) {
      this.brakeCount++
      this.lastBrakeT = this.t
    }
    this.prevBrake = braking

    for (const alert of out.alerts) this.emitAlert(alert)

    const progress = Math.min(99.9, (this.t / spec.durationSec) * 100)
    this.frame = {
      t: this.t,
      speedKmh: o.speedKmh,
      ax: o.ax,
      ay: o.ay,
      ttc,
      frontDistance: leader ? leader.distance : Infinity,
      laneOffsetCm: laneOffset * 100,
      progress,
      distanceM: this.distance,
    }

    for (const p of [25, 50, 75]) {
      if (progress >= p && !this.milestones.has(p)) {
        this.milestones.add(p)
        this.onLog?.('info', `仿真进度 ${p}% · 已行驶 ${(this.distance / 1000).toFixed(2)} km · ${o.speedKmh.toFixed(0)} km/h`)
      }
    }

    if (this.t >= spec.durationSec) this.finish()
  }

  private emitAlert(alert: { level: 'info' | 'warn' | 'danger'; text: string }) {
    if (alert.level === 'info') return
    const key = alert.text.slice(0, 6)
    const last = this.alertCooldowns.get(key) ?? -99
    if (this.t - last < 3) return
    this.alertCooldowns.set(key, this.t)
    const level: 'warn' | 'error' = alert.level === 'danger' ? 'error' : 'warn'
    this.onAlert?.(level, alert.text)
    this.onLog?.(level, alert.text)
  }

  private finish() {
    const spec = this.spec
    if (!spec) return
    this.running = false
    this.finished = true
    this.frame = { ...this.frame, progress: 100, t: this.t, distanceM: this.distance }
    this.onFrame?.(this.frame)
    this.onFinish?.(this.buildResult(spec))
  }

  private buildResult(spec: ScenarioSpec): SimResult {
    const samples = this.samples
    const speeds = samples.map((s) => s.speedKmh)
    const limit = spec.speedLimitKmh

    const overSpeed = samples.filter((s) => s.speedKmh > limit * 1.05).length
    const ttcs = samples.map((s) => s.ttc).filter((v) => Number.isFinite(v) && v > 0)
    const headways = samples
      .filter((s) => Number.isFinite(s.frontDistance) && s.frontDistance > 0 && s.speedKmh > 5)
      .map((s) => s.frontDistance / (s.speedKmh / 3.6))
      .filter((v) => Number.isFinite(v) && v > 0)

    const metrics: SimMetric = {
      avgSpeedKmh: +mean(speeds).toFixed(1),
      maxSpeedKmh: +(speeds.length ? Math.max(...speeds) : 0).toFixed(1),
      lonAccel: +(samples.length ? Math.max(...samples.map((s) => Math.abs(s.ax))) : 0).toFixed(2),
      latAccel: +(samples.length ? Math.max(...samples.map((s) => Math.abs(s.ay))) : 0).toFixed(2),
      minTtcSec: ttcs.length ? +Math.min(...ttcs).toFixed(1) : 9.9,
      headwaySec: headways.length ? +mean(headways).toFixed(1) : 2.5,
      laneDeviationCm: +(samples.length ? Math.max(...samples.map((s) => Math.abs(s.laneOffset))) * 100 : 0).toFixed(0),
      brakeCount: this.brakeCount,
      overSpeedRatio: +(samples.length ? overSpeed / samples.length : 0).toFixed(3),
    }

    const collision = samples.some((s) =>
      (Number.isFinite(s.frontDistance) && s.frontDistance > 0 && s.frontDistance < 2) ||
      (Number.isFinite(s.ttc) && s.ttc > 0 && s.ttc <= 0.2),
    )

    return {
      metrics,
      collision,
      takeover: false,
      durationSec: +this.t.toFixed(1),
      distanceM: +this.distance.toFixed(1),
    }
  }
}
