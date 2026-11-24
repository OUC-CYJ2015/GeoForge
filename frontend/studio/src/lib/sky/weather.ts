import { MathUtils, Matrix4, Vector3 } from 'three'
import { getMoonDirectionECEF, getSunDirectionECEF } from '@takram/three-atmosphere'
import { Ellipsoid, Geodetic } from '@takram/three-geospatial'

/**
 * 世界坐标系约定（与参考工程 F:\ThreeJS\vue3-threejs 一致）：
 *   X = 东, Y = 天顶, Z = 南  —— 即「东-天-南」右手系。
 * takram 的大气/云以 ECEF 为参考，因此需要一个 origin 处的 ENU→ECEF 变换。
 */
export interface WorldFrame {
  origin: Vector3
  worldToECEF: Matrix4
  ecefToWorld: Matrix4
}

export function makeWorldFrame(lonDeg: number, latDeg: number): WorldFrame {
  const origin = new Geodetic(MathUtils.degToRad(lonDeg), MathUtils.degToRad(latDeg)).toECEF()
  // ENU(east, north, up) → 再绕 X 轴 90°，得到 (east, up, south)
  const worldToECEF = Ellipsoid.WGS84.getEastNorthUpFrame(origin).multiply(
    new Matrix4().makeRotationX(Math.PI / 2),
  )
  const ecefToWorld = worldToECEF.clone().invert()
  return { origin, worldToECEF, ecefToWorld }
}

const YEAR = 2026
const HOURS_PER_YEAR = 365 * 24

export function normalizeLocalDate(dayOfYear: number, timeOfDay: number) {
  const day = Number.isFinite(dayOfYear) ? MathUtils.clamp(Math.floor(dayOfYear), 1, 365) : 172
  const hour = Number.isFinite(timeOfDay) ? timeOfDay : 15
  const total = MathUtils.euclideanModulo((day - 1) * 24 + hour, HOURS_PER_YEAR)
  return { dayOfYear: Math.floor(total / 24) + 1, timeOfDay: total % 24 }
}

/** 当地平太阳时 → UTC 日期（经度 / 15 小时时差） */
export function localSolarDate(dayOfYear: number, timeOfDay: number, lonDeg: number): Date {
  return new Date(
    Date.UTC(YEAR, 0, 1) + ((dayOfYear - 1) * 24 + timeOfDay - lonDeg / 15) * 3600 * 1000,
  )
}

export function formatDayOfYear(dayOfYear: number) {
  const date = new Date(Date.UTC(YEAR, 0, dayOfYear))
  return `${String(date.getUTCMonth() + 1).padStart(2, '0')} / ${String(date.getUTCDate()).padStart(2, '0')}`
}

/** 日期 + 时刻驱动的太阳/月亮方向（世界系，单位向量） */
export class SunClock {
  dayOfYear = 172
  timeOfDay = 15.5
  readonly sunDirection = new Vector3()
  readonly moonDirection = new Vector3()

  private frame: WorldFrame
  private lonDeg: number

  constructor(frame: WorldFrame, lonDeg: number, dayOfYear = 172, timeOfDay = 15.5) {
    this.frame = frame
    this.lonDeg = lonDeg
    this.setDate(dayOfYear, timeOfDay)
  }

  setFrame(frame: WorldFrame, lonDeg: number) {
    this.frame = frame
    this.lonDeg = lonDeg
    this.setDate(this.dayOfYear, this.timeOfDay)
  }

  setDate(dayOfYear: number, timeOfDay: number) {
    Object.assign(this, normalizeLocalDate(dayOfYear, timeOfDay))
    const date = localSolarDate(this.dayOfYear, this.timeOfDay, this.lonDeg)
    getSunDirectionECEF(date, this.sunDirection, this.frame.origin).transformDirection(
      this.frame.ecefToWorld,
    )
    getMoonDirectionECEF(date, this.moonDirection, this.frame.origin).transformDirection(
      this.frame.ecefToWorld,
    )
  }

  directionAtLocalSolarTime(timestamp: number) {
    const date = new Date(timestamp - this.lonDeg * 240000)
    return getSunDirectionECEF(date, new Vector3(), this.frame.origin).transformDirection(this.frame.ecefToWorld)
  }

  /** 时间推进（秒），用于「时间流动」动画 */
  advance(deltaSeconds: number, speed: number) {
    this.setDate(this.dayOfYear, this.timeOfDay + deltaSeconds * speed)
  }

  get sunElevationDeg() {
    return MathUtils.radToDeg(Math.asin(MathUtils.clamp(this.sunDirection.y, -1, 1)))
  }

  get sunAzimuthDeg() {
    return MathUtils.euclideanModulo(
      MathUtils.radToDeg(Math.atan2(this.sunDirection.x, -this.sunDirection.z)),
      360,
    )
  }

  /** 昼夜插值权重：0 = 夜，1 = 日 */
  get daylight() {
    return MathUtils.smoothstep(this.sunDirection.y, -0.16, 0.22)
  }
}
