// 工况生成：把 SimScenario（业务字段）翻译成三维仿真引擎可执行的世界描述
import type { ScenarioTraffic, ScenarioWeather, SimScenario } from '@/types'

export type RoadPresetKey = 'highway' | 'urban' | 'rural' | 'intersection'

export interface WeatherParams {
  name: string
  friction: number
  sky: number
  ambient: number
  fogColor: number
  fogDensity: number
  ground: number
}

export const WEATHER_PARAMS: Record<ScenarioWeather, WeatherParams> = {
  clear: { name: '晴', friction: 1, sky: 0x87ceeb, ambient: 1, fogColor: 0xa0c0d8, fogDensity: 0.0016, ground: 0x4a6b3a },
  cloudy: { name: '多云', friction: 0.95, sky: 0x708090, ambient: 0.8, fogColor: 0x8090a0, fogDensity: 0.005, ground: 0x48653a },
  rain: { name: '雨', friction: 0.6, sky: 0x4a5568, ambient: 0.55, fogColor: 0x4a5568, fogDensity: 0.014, ground: 0x3c5233 },
  snow: { name: '雪', friction: 0.4, sky: 0xc8d2dc, ambient: 0.7, fogColor: 0xd8e0e6, fogDensity: 0.02, ground: 0xd9e2e8 },
  fog: { name: '雾', friction: 0.5, sky: 0xd0d0c8, ambient: 0.6, fogColor: 0xcccccc, fogDensity: 0.075, ground: 0x55603f },
  night: { name: '夜间', friction: 0.85, sky: 0x0a0d1a, ambient: 0.25, fogColor: 0x1a2230, fogDensity: 0.009, ground: 0x1f2a1c },
}

export interface RoadPreset {
  key: RoadPresetKey
  name: string
  laneWidth: number
  lanesPerSide: number
  shoulderWidth: number
  speedLimit: number
  roadLength: number
}

export const ROAD_PRESETS: Record<RoadPresetKey, RoadPreset> = {
  highway: {
    key: 'highway', name: '高速公路', laneWidth: 3.75, lanesPerSide: 3,
    shoulderWidth: 2.5, speedLimit: 120, roadLength: 4000,
  },
  urban: {
    key: 'urban', name: '城市快速路', laneWidth: 3.5, lanesPerSide: 2,
    shoulderWidth: 1.5, speedLimit: 80, roadLength: 2500,
  },
  rural: {
    key: 'rural', name: '乡村道路', laneWidth: 3.25, lanesPerSide: 1,
    shoulderWidth: 1, speedLimit: 60, roadLength: 3000,
  },
  intersection: {
    key: 'intersection', name: '交叉口', laneWidth: 3.5, lanesPerSide: 2,
    shoulderWidth: 1, speedLimit: 50, roadLength: 600,
  },
}

export type SpecialEventType = 'cutin' | 'brake' | 'pedestrian' | 'obstacle' | 'construction'

export interface SpecialEvent {
  type: SpecialEventType
  label: string
  triggerX: number
  triggerY: number
  obsSize?: number
  length?: number
}

export interface TrafficVehicle {
  id: string
  /** 沿道路方向位置（m），主车从 0 起步 */
  x: number
  /** 横向位置（m，右正左负） */
  y: number
  /** km/h */
  speedKmh: number
  lane: number
  /** 0 = 同向，1 = 对向 */
  side: 0 | 1
  isTruck: boolean
  color: number
}

export interface ScenarioSpec {
  scenarioId: string
  seed: number
  preset: RoadPreset
  weatherKey: ScenarioWeather
  weather: WeatherParams
  traffic: TrafficVehicle[]
  specialEvent: SpecialEvent | null
  /** 主车所在车道中心线（m） */
  egoLaneY: number
  speedLimitKmh: number
  durationSec: number
  label: string
}

const TRAFFIC_DENSITY: Record<ScenarioTraffic, number> = {
  light: 0.3,
  medium: 0.6,
  heavy: 0.9,
}

const EVENT_BY_TYPE: Record<string, SpecialEventType | null> = {
  跟车: 'brake',
  变道: 'cutin',
  匝道汇入: 'cutin',
  紧急避险: 'obstacle',
  交叉口直行: null,
  夜间会车: null,
}

function presetKeyFor(type: string): RoadPresetKey {
  if (type.includes('交叉口')) return 'intersection'
  if (type.includes('夜间会车')) return 'rural'
  if (type.includes('变道')) return 'urban'
  return 'highway'
}

function hashSeed(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  }
  return h >>> 0
}

function mulberry32(a: number): () => number {
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickVehicleColor(rand: () => number): number {
  const colors = [0xffffff, 0x333333, 0x1a1a1a, 0xd13232, 0x1976d2, 0x2e7d32, 0xf5f5f5, 0x795548, 0x9c27b0]
  return colors[Math.floor(rand() * colors.length)]
}

function generateTraffic(preset: RoadPreset, density: number, baseSpeedKmh: number, rand: () => number): TrafficVehicle[] {
  const vehicles: TrafficVehicle[] = []
  // 平均约 120 m 一辆车，按密度缩放
  const perLane = Math.max(1, Math.floor((preset.roadLength / 120) * density))

  for (let side = 0; side < 2; side++) {
    const sign = side === 0 ? 1 : -1
    for (let lane = 0; lane < preset.lanesPerSide; lane++) {
      const laneY = sign * preset.laneWidth * (lane + 0.5)
      let x = 60
      for (let i = 0; i < perLane; i++) {
        x += 60 + rand() * 100
        if (x > preset.roadLength - 40) break
        const factor = 0.55 + rand() * 0.4
        vehicles.push({
          id: `v_${side}_${lane}_${i}`,
          x,
          y: laneY,
          speedKmh: baseSpeedKmh * factor,
          lane,
          side: side as 0 | 1,
          isTruck: rand() < 0.15,
          color: pickVehicleColor(rand),
        })
      }
    }
  }
  return vehicles
}

function buildEvent(type: SpecialEventType | null, preset: RoadPreset, egoLaneY: number, rand: () => number): SpecialEvent | null {
  if (!type) return null
  const triggerX = 200 + rand() * Math.min(400, preset.roadLength - 300)
  switch (type) {
    case 'cutin':
      return { type, label: '前方车辆切入', triggerX, triggerY: egoLaneY }
    case 'brake':
      return { type, label: '前车急刹', triggerX, triggerY: egoLaneY }
    case 'pedestrian':
      return { type, label: '行人横穿', triggerX, triggerY: egoLaneY - 3 }
    case 'obstacle':
      return { type, label: '路面障碍物', triggerX, triggerY: egoLaneY, obsSize: 1.5 }
    case 'construction':
      return { type, label: '施工围挡', triggerX, triggerY: egoLaneY + preset.laneWidth, obsSize: 1.2, length: 40 }
    default:
      return null
  }
}

/** 把业务工况翻译成可执行仿真世界 */
export function buildScenarioSpec(scenario: SimScenario): ScenarioSpec {
  const seed = hashSeed(scenario.id)
  const rand = mulberry32(seed)
  const base = ROAD_PRESETS[presetKeyFor(scenario.type)]
  const weather = WEATHER_PARAMS[scenario.weather] ?? WEATHER_PARAMS.clear

  // 按本车行驶距离动态扩展道路长度，避免跑出路面
  const travel = (scenario.targetSpeedKmh / 3.6) * scenario.durationSec
  const roadLength = Math.min(6000, Math.max(base.roadLength, Math.ceil(travel + 700)))
  const preset: RoadPreset = { ...base, roadLength }

  const egoLane = Math.floor(preset.lanesPerSide / 2)
  const egoLaneY = preset.laneWidth * (egoLane + 0.5)

  const density = TRAFFIC_DENSITY[scenario.traffic] ?? 0.6
  const traffic = generateTraffic(preset, density, scenario.targetSpeedKmh, rand)
  const specialEvent = buildEvent(EVENT_BY_TYPE[scenario.type] ?? null, preset, egoLaneY, rand)

  const label = `${preset.name} · ${weather.name} · ${scenario.type}`

  return {
    scenarioId: scenario.id,
    seed,
    preset,
    weatherKey: scenario.weather,
    weather,
    traffic,
    specialEvent,
    egoLaneY,
    speedLimitKmh: scenario.targetSpeedKmh,
    durationSec: scenario.durationSec,
    label,
  }
}
