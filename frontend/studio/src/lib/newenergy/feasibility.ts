export interface WeatherHour {
  time: number
  ghi: number
  dni: number
  dhi: number
  temperature: number
}

export interface MarketHour {
  time: number
  load: number
  purchase: number
  sale: number
}

export interface ArrayGroup {
  capacity: number
  azimuth: number
  tilt: number
  shading: number
}

type Center = readonly [number, number]
const hour = 3_600_000
const radians = Math.PI / 180
export const modelVersion = 'geoforge-pv-hourly-v1'

function parseRows<T>(text: string, header: string, map: (time: number, values: number[]) => T): T[] {
  const [first, ...lines] = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  if (first !== header || !lines.length) throw new Error(`CSV 表头应为 ${header}`)
  const columns = header.split(',').length
  let previous: number | undefined
  return lines.map((line, i) => {
    const [timestamp, ...fields] = line.split(',').map((field) => field.trim())
    const time = Date.parse(timestamp ?? '')
    const values = fields.map((field) => field === '' ? NaN : Number(field))
    if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp ?? '') || !Number.isFinite(time) || time % hour ||
      values.length !== columns - 1 || values.some((value) => !Number.isFinite(value)) ||
      (previous !== undefined && time - previous !== hour)) {
      throw new Error(`CSV 第 ${i + 2} 行存在缺测、时间断档或格式错误`)
    }
    previous = time
    try { return map(time, values) } catch { throw new Error(`CSV 第 ${i + 2} 行数值超出范围`) }
  })
}

export const weatherHeader = 'timestamp,ghi_wm2,dni_wm2,dhi_wm2,temperature_c'
export const marketHeader = 'timestamp,load_kwh,purchase_cny_kwh,sale_cny_kwh'

export function parseWeather(csv: string): WeatherHour[] {
  return parseRows(csv, weatherHeader, (time, [ghi, dni, dhi, temperature]) => {
    if ([ghi, dni, dhi].some((value) => value < 0 || value > 1600) || temperature < -100 || temperature > 80) throw new Error()
    return { time, ghi, dni, dhi, temperature }
  })
}

export function parseMarket(csv: string): MarketHour[] {
  return parseRows(csv, marketHeader, (time, [load, purchase, sale]) => {
    if (load < 0) throw new Error()
    return { time, load, purchase, sale }
  })
}

export async function fetchPowerWeather(center: Center, year: number, signal?: AbortSignal) {
  const parameters = ['ALLSKY_SFC_SW_DWN', 'ALLSKY_SFC_SW_DNI', 'ALLSKY_SFC_SW_DIFF', 'T2M']
  const query = new URLSearchParams({ parameters: parameters.join(','), community: 'RE',
    longitude: String(center[0]), latitude: String(center[1]), start: `${year}0101`,
    end: `${year}1231`, format: 'JSON', 'time-standard': 'UTC' })
  const response = await fetch(`https://power.larc.nasa.gov/api/temporal/hourly/point?${query}`, { signal })
  if (!response.ok) throw new Error(`NASA POWER 请求失败（HTTP ${response.status}）`)
  const data = await response.json()
  const series = data.properties?.parameter
  const lines = [weatherHeader]
  for (let time = Date.UTC(year, 0, 1); time < Date.UTC(year + 1, 0, 1); time += hour) {
    const iso = new Date(time).toISOString()
    const key = iso.slice(0, 13).replace(/[-T]/g, '')
    lines.push([iso, ...parameters.map((parameter) => series?.[parameter]?.[key])].join(','))
  }
  return parseWeather(lines.join('\n'))
}

function sunVector(time: number, [longitude, latitude]: Center) {
  const date = new Date(time + hour / 2)
  const day = Math.floor((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / (24 * hour))
  const utc = date.getUTCHours() + date.getUTCMinutes() / 60
  const angle = 2 * Math.PI / 365 * (day + (utc - 12) / 24)
  const declination = 0.006918 - 0.399912 * Math.cos(angle) + 0.070257 * Math.sin(angle)
    - 0.006758 * Math.cos(2 * angle) + 0.000907 * Math.sin(2 * angle)
    - 0.002697 * Math.cos(3 * angle) + 0.00148 * Math.sin(3 * angle)
  const equation = 229.18 * (0.000075 + 0.001868 * Math.cos(angle) - 0.032077 * Math.sin(angle)
    - 0.014615 * Math.cos(2 * angle) - 0.040849 * Math.sin(2 * angle))
  const arc = (utc * 15 + longitude + equation / 4 - 180) * radians
  const lat = latitude * radians
  return [
    -Math.cos(declination) * Math.sin(arc),
    Math.cos(lat) * Math.sin(declination) - Math.sin(lat) * Math.cos(declination) * Math.cos(arc),
    Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(arc),
  ]
}

export function simulatePv(weather: WeatherHour[], center: Center, arrays: ArrayGroup[], settings: {
  inverterKw: number; efficiency: number; systemLoss: number; utcOffset: number
}) {
  const groups = arrays.map(({ capacity, azimuth, tilt, shading }) => {
    const t = tilt * radians
    const a = azimuth * radians
    return { capacity, shading, east: Math.sin(t) * Math.sin(a), north: Math.sin(t) * Math.cos(a), up: Math.cos(t) }
  })
  return weather.map((row) => {
    const [east, north, up] = sunVector(row.time, center)
    let ideal = 0
    let shaded = 0
    let dc = 0
    for (const group of groups) {
      const beam = up > 0 ? row.dni * Math.max(0, east * group.east + north * group.north + up * group.up) : 0
      const poa = beam + row.dhi * (1 + group.up) / 2 + row.ghi * 0.2 * (1 - group.up) / 2
      const cellTemperature = row.temperature + poa * (45 - 20) / 800
      const nominal = group.capacity * poa / 1000
      const unshadedFraction = 1 - group.shading
      ideal += nominal
      shaded += nominal * unshadedFraction
      dc += nominal * unshadedFraction * Math.max(0, 1 - 0.0035 * (cellTemperature - 25))
    }
    const afterSystemLoss = dc * (1 - settings.systemLoss)
    const unclipped = afterSystemLoss * settings.efficiency
    const ac = Math.min(settings.inverterKw, unclipped)
    return { time: row.time, month: new Date(row.time + settings.utcOffset * hour).toISOString().slice(0, 7),
      ac, ideal, shadingLoss: ideal - shaded, temperatureLoss: shaded - dc,
      systemLoss: dc - afterSystemLoss, inverterLoss: afterSystemLoss - unclipped, clipping: unclipped - ac }
  })
}

export function settleEnergy(generation: ReturnType<typeof simulatePv>, market: MarketHour[], settings: {
  mode: 'surplus' | 'full' | 'market'; exportLimit: number; contractShare: number; contractPrice: number; degradationFactor: number
}) {
  if (market.length !== generation.length || market.some(({ time }, i) => time !== generation[i].time)) {
    throw new Error('负荷与电价 CSV 必须与气象数据逐时对齐')
  }
  const totals = { consumed: 0, exported: 0, curtailed: 0, avoidedCost: 0, saleRevenue: 0, spotExposure: 0 }
  generation.forEach(({ ac }, i) => {
    const { load, purchase, sale } = market[i]
    const available = ac * settings.degradationFactor
    const consumed = settings.mode === 'full' ? 0 : Math.min(available, load)
    const exported = Math.min(available - consumed, settings.exportLimit)
    const contract = settings.mode === 'market' ? exported * settings.contractShare : 0
    totals.consumed += consumed
    totals.exported += exported
    totals.curtailed += available - consumed - exported
    totals.avoidedCost += consumed * purchase
    totals.saleRevenue += contract * settings.contractPrice + (exported - contract) * sale
    totals.spotExposure += exported - contract
  })
  return totals
}

export function evaluateFinance(years: number, investment: number, discount: number, annualNet: (year: number) => number) {
  const rows = Array.from({ length: years }, (_, i) => annualNet(i + 1))
  const npvAt = (rate: number) => rows.reduce((sum, net, i) => sum + net / (1 + rate) ** (i + 1), -investment)
  let cumulative = -investment
  let payback: number | null = null
  const cashFlow = rows.map((net, i) => {
    if (payback === null && cumulative < 0 && cumulative + net >= 0) payback = i - cumulative / net
    cumulative += net
    return { year: i + 1, net, cumulative }
  })
  let irr: number | null = null
  if (investment > 0 && rows.every((net) => net >= 0) && npvAt(-0.99) > 0 && npvAt(10) < 0) {
    let low = -0.99
    let high = 10
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2
      if (npvAt(mid) > 0) low = mid
      else high = mid
    }
    irr = (low + high) / 2
  }
  return { cashFlow, npv: npvAt(discount), payback, irr }
}
