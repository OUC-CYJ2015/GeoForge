export interface ShadowSettings {
  mode: 'instant' | 'range'
  start: string
  end: string
  from: string
  to: string
  days: number
  minutes: number
}

export const shadowColors = ['#2463eb', '#21b769', '#f2d43d', '#f78528', '#de3443']
export const shadowGradient = `linear-gradient(to right, ${shadowColors.join(', ')})`
export const MAX_SHADOW_SAMPLES = 4096
const DAY = 86400000

export function shadowTimes(settings: ShadowSettings) {
  const date = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN
  const time = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN
  const start = date(settings.start), from = time(settings.from)
  if (!Number.isFinite(start + from)) throw new Error('请选择日期和模拟时间')
  if (settings.mode === 'instant') return [start + from * 60000]
  const end = date(settings.end), to = time(settings.to)
  if (!(end >= start && to >= from && Number.isInteger(settings.days) && settings.days >= 1 &&
    Number.isInteger(settings.minutes) && settings.minutes >= 1)) throw new Error('请检查日期范围、每日时段和采样间隔')
  const count = (Math.floor((end - start) / (DAY * settings.days)) + 1) *
    (Math.floor((to - from) / settings.minutes) + 1)
  if (count > MAX_SHADOW_SAMPLES) throw new Error(`采样超过 ${MAX_SHADOW_SAMPLES} 次，请增大间隔或缩短时段`)
  const times: number[] = []
  for (let day = start; day <= end; day += DAY * settings.days) {
    for (let minute = from; minute <= to; minute += settings.minutes) times.push(day + minute * 60000)
  }
  return times
}

export interface ShadowPanel {
  id: string
  matrix: number[]
}
export interface ShadowResult {
  scores: Record<string, number>
  mean: number
  shaded: number
  samples: number
}
export interface ShadowJob {
  triangles: Float32Array
  sun: number[][]
  layouts: ShadowPanel[][]
}
