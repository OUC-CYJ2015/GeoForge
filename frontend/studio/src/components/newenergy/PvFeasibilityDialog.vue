<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef } from 'vue'
import type { EnergyFacility, EnergyZone, Project } from '@/types'
import { evaluateFinance, fetchPowerWeather, marketHeader, modelVersion, parseMarket,
  parseWeather, settleEnergy, simulatePv, weatherHeader, type ArrayGroup, type WeatherHour } from '@/lib/newenergy/feasibility'

const props = defineProps<{ project: Project; schemeId: string; facilities: EnergyFacility[]; zones: EnergyZone[] }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const weather = shallowRef<{ source: string; rows: WeatherHour[] }>()
const market = shallowRef<{ source: string; rows: ReturnType<typeof parseMarket> }>()
const result = shallowRef<ReturnType<typeof calculate>>()
const busy = ref(false)
const error = ref('')
const year = ref(new Date().getUTCFullYear() - 2)
let request: AbortController | undefined

const arrays = computed(() => {
  const groups = new Map<string, ArrayGroup>()
  const shading = new Map(props.zones.map((zone) => [zone.id, zone.shadingRatio]))
  for (const facility of props.facilities) {
    if (facility.kind !== 'pv' || !facility.capacityKw) continue
    const group = { azimuth: facility.rotationDeg, tilt: facility.tiltDeg ?? 0,
      shading: shading.get(facility.zoneId) ?? 0, capacity: facility.capacityKw }
    const key = JSON.stringify([group.azimuth, group.tilt, group.shading])
    const existing = groups.get(key)
    if (existing) existing.capacity += group.capacity
    else groups.set(key, group)
  }
  return [...groups.values()]
})
const capacity = computed(() => arrays.value.reduce((sum, group) => sum + group.capacity, 0))
const materials = computed(() => {
  const groups = new Map<string, { kind: string; spec: string; quantity: number; ids: string[] }>()
  for (const facility of props.facilities) {
    const kind = { pv: '光伏组件', charger: '充电桩', storage: '储能柜' }[facility.kind]
    const spec = facility.kind === 'pv' ? `${facility.capacityKw ?? '未填写'} kWp` :
      facility.kind === 'charger' ? `${facility.powerKw ?? '未填写'} kW` : `${facility.energyKwh ?? '未填写'} kWh`
    const key = `${kind}/${spec}`
    const group = groups.get(key) ?? { kind, spec, quantity: 0, ids: [] }
    group.quantity++
    group.ids.push(facility.id)
    groups.set(key, group)
  }
  return [...groups.values()]
})
const form = reactive({ inverterKw: Number((capacity.value * 0.9).toFixed(3)), efficiency: 97,
  systemLoss: 8, utcOffset: 8, exportLimit: Math.ceil(capacity.value),
  investment: 0, opex: 0, years: 25, discount: 8, degradation: 0.5,
  contractShare: 50, contractPrice: 0.35 })
const fields = [
  ['inverterKw', '逆变器 AC 容量（kW）', 0, 1e8], ['efficiency', '逆变器效率（%）', 0, 100],
  ['systemLoss', '其他系统损耗（%）', 0, 100], ['utcOffset', '统计时区（UTC 偏移小时）', -12, 14],
  ['exportLimit', '并网出口上限（kW）', 0, 1e8], ['investment', '初始投资（元）', 0, 1e12],
  ['opex', '年度运维（元）', 0, 1e12], ['years', '经营期（年）', 1, 50],
  ['discount', '折现率（%）', 0, 100], ['degradation', '年衰减率（%）', 0, 100],
  ['contractShare', '市场化情景合约比例（%）', 0, 100], ['contractPrice', '合约价格（元/kWh）', -100, 100],
] as const

const signature = computed(() => JSON.stringify([props.project.id, props.schemeId, props.project.center, arrays.value, form]))
const stale = computed(() => result.value && (result.value.signature !== signature.value ||
  result.value.inputs.weather !== weather.value || result.value.inputs.market !== market.value))

onMounted(() => dialog.value?.showModal())
onUnmounted(() => request?.abort())

async function readCsv(event: Event, kind: 'weather' | 'market') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  error.value = ''
  busy.value = true
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('CSV 大小上限为 10 MB')
    const csv = await file.text()
    if (kind === 'weather') weather.value = { source: file.name, rows: parseWeather(csv) }
    else market.value = { source: file.name, rows: parseMarket(csv) }
  } catch (cause) {
    error.value = String(cause)
  } finally {
    busy.value = false
    input.value = ''
  }
}

async function loadPublicWeather() {
  const selectedYear = year.value
  const controller = new AbortController()
  request = controller
  error.value = ''
  busy.value = true
  try {
    if (!Number.isInteger(selectedYear) || selectedYear < 2001 || selectedYear >= new Date().getUTCFullYear()) {
      throw new Error('请输入 2001 年起的完整历史年份')
    }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
    const rows = await fetchPowerWeather(props.project.center, selectedYear, signal)
    weather.value = { source: `NASA POWER ${selectedYear} UTC`, rows }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = `公开气象获取失败，可改用 CSV。${String(cause)}`
  } finally {
    busy.value = false
  }
}

function calculate() {
  const input = weather.value
  if (!input || !capacity.value) throw new Error('请先导入气象数据并为当前方案布置光伏组件')
  if (fields.some(([key, , min, max]) => !Number.isFinite(form[key]) || form[key] < min || form[key] > max) ||
      !Number.isInteger(form.years) || form.inverterKw <= 0 || form.efficiency <= 0) {
    throw new Error('请检查仿真及经济参数')
  }
  const parameters = { ...form }
  const hourly = simulatePv(input.rows, props.project.center, arrays.value, { inverterKw: form.inverterKw,
    efficiency: form.efficiency / 100, systemLoss: form.systemLoss / 100, utcOffset: form.utcOffset })
  const monthly: Record<string, { ac: number; shading: number; temperature: number; system: number; inverter: number; clipping: number }> = {}
  for (const row of hourly) {
    const month = monthly[row.month] ??= { ac: 0, shading: 0, temperature: 0, system: 0, inverter: 0, clipping: 0 }
    month.ac += row.ac
    month.shading += row.shadingLoss
    month.temperature += row.temperatureLoss
    month.system += row.systemLoss
    month.inverter += row.inverterLoss
    month.clipping += row.clipping
  }
  const total = hourly.reduce((sum, row) => sum + row.ac, 0)
  const marketInput = market.value
  const start = new Date(hourly[0].time)
  const fullYear = start.getTime() === Date.UTC(start.getUTCFullYear(), 0, 1) &&
    hourly.at(-1)?.time === Date.UTC(start.getUTCFullYear() + 1, 0, 1) - 3600000
  if (marketInput && !fullYear) throw new Error('经济与交易测算需要一整个 UTC 年的逐时数据')
  const scenarios = marketInput ? (['surplus', 'full', 'market'] as const).map((mode) => {
    const settle = (annualYear: number, generationFactor = 1) => settleEnergy(hourly, marketInput.rows, { mode,
      exportLimit: form.exportLimit, contractShare: form.contractShare / 100, contractPrice: form.contractPrice,
      degradationFactor: generationFactor * (1 - form.degradation / 100) ** (annualYear - 1) })
    const settlement = settle(1)
    const financials = (investmentFactor: number, priceFactor: number, generationFactor: number) =>
      evaluateFinance(form.years, form.investment * investmentFactor, form.discount / 100, (annualYear) => {
        const annual = settle(annualYear, generationFactor)
        return (annual.avoidedCost + annual.saleRevenue) * priceFactor - form.opex
      })
    const sensitivity = [
      { label: '投资', low: financials(0.9, 1, 1).npv, high: financials(1.1, 1, 1).npv },
      { label: '电价', low: financials(1, 0.9, 1).npv, high: financials(1, 1.1, 1).npv },
      { label: '发电量', low: financials(1, 1, 0.9).npv, high: financials(1, 1, 1.1).npv },
    ]
    return { mode, ...settlement, ...financials(1, 1, 1), sensitivity }
  }) : []
  return { signature: signature.value, modelVersion, projectId: props.project.id, schemeId: props.schemeId,
    center: [...props.project.center], arrays: arrays.value, parameters, inputs: { weather: input, market: marketInput },
    monthly, hourly, total, fullYear, specificYield: total / capacity.value, scenarios }
}

function run() {
  error.value = ''
  try { result.value = calculate() } catch (cause) { error.value = String(cause) }
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function exportMaterials() {
  const escape = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`
  const rows = materials.value.map(({ kind, spec, quantity, ids }) => [kind, spec, quantity, '件', ids.join(' ')].map(escape).join(','))
  download('pv-equipment-list.csv', '\uFEFF类别,规格,数量,单位,来源对象 ID\r\n' + rows.join('\r\n'), 'text/csv;charset=utf-8')
}

const scenarioLabels = { surplus: '自发自用、余电上网', full: '全额上网', market: '市场化售电' }
const format = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
</script>

<template>
  <dialog ref="dialog" class="pv-study" @close="emit('close')">
    <header><h2>光伏发电与可研测算</h2><button class="btn btn--ghost" type="button" @click="dialog?.close()">关闭</button></header>
    <p>{{ project.name }} · 当前方案 {{ format(capacity) }} kWp</p>
    <section v-if="materials.length">
      <h3>场景设备清单</h3>
      <div class="pv-table"><table>
        <thead><tr><th>设备</th><th>规格</th><th>数量（件）</th></tr></thead>
        <tbody><tr v-for="row in materials" :key="row.kind + row.spec">
          <td>{{ row.kind }}</td><td>{{ row.spec }}</td><td>{{ row.quantity }}</td>
        </tr></tbody>
      </table></div>
      <button type="button" class="btn btn--ghost" @click="exportMaterials">导出设备 CSV</button>
    </section>
    <section>
      <h3>逐时气象与交易数据</h3>
      <p>时间戳使用带时区的 ISO 8601，按整点连续排列。交易 CSV 需覆盖与气象一致的一整年。</p>
      <label>气象 CSV <input type="file" accept=".csv" :disabled="busy" @change="readCsv($event, 'weather')" /></label>
      <button type="button" class="btn btn--ghost" @click="download('weather-template.csv', weatherHeader + '\n2024-01-01T00:00:00Z,0,0,0,20\n', 'text/csv')">气象模板</button>
      <label>历史气象年份 <input v-model.number="year" type="number" min="2001" :disabled="busy" /></label>
      <button type="button" class="btn btn--ghost" :disabled="busy" @click="loadPublicWeather">获取 NASA POWER 气象</button>
      <p v-if="weather">{{ weather.source }} · {{ weather.rows.length }} 小时</p>
      <label>负荷与价格 CSV <input type="file" accept=".csv" :disabled="busy" @change="readCsv($event, 'market')" /></label>
      <button type="button" class="btn btn--ghost" @click="download('market-template.csv', marketHeader + '\n2024-01-01T00:00:00Z,0,0.55,0.35\n', 'text/csv')">交易模板</button>
      <button v-if="market" type="button" class="btn btn--ghost" :disabled="busy" @click="market = undefined">移除交易数据</button>
      <p v-if="market">{{ market.source }} · {{ market.rows.length }} 小时</p>
    </section>
    <section>
      <h3>仿真与经济参数</h3>
      <form @submit.prevent="run">
        <div class="pv-fields">
          <label v-for="[key, label, min, max] in fields" :key="key">{{ label }}
            <input v-model.number="form[key]" type="number" :min="min" :max="max" :step="key === 'years' ? 1 : 'any'" required />
          </label>
        </div>
        <button class="btn btn--primary" :disabled="busy" type="submit">{{ busy ? '正在加载数据' : '运行仿真' }}</button>
      </form>
    </section>
    <p v-if="error" role="alert" class="pv-error">{{ error }}</p>
    <section v-if="result">
      <h3>{{ result.fullYear ? '全年发电' : '所选时段发电' }} · {{ format(result.total) }} kWh</h3>
      <p v-if="stale" role="status">输入已变更，重新计算后可导出。</p>
      <p>单位装机发电量 {{ format(result.specificYield) }} kWh/kWp</p>
      <div class="pv-table"><table>
        <thead><tr><th>月份</th><th>交流发电</th><th>遮挡损耗</th><th>温度损耗</th><th>系统损耗</th><th>逆变损耗</th><th>削峰</th></tr></thead>
        <tbody><tr v-for="(row, month) in result.monthly" :key="month"><td>{{ month }}</td>
          <td v-for="(value, key) in row" :key="key">{{ format(value) }}</td></tr></tbody>
      </table></div>
      <div v-if="result.scenarios.length" class="pv-table"><table>
        <thead><tr><th>售电情景</th><th>自用 kWh</th><th>出口 kWh</th><th>限发 kWh</th><th>首年收入（元）</th><th>NPV（元）</th><th>IRR</th><th>回收期（年）</th></tr></thead>
        <tbody><tr v-for="row in result.scenarios" :key="row.mode"><td>{{ scenarioLabels[row.mode] }}</td>
          <td>{{ format(row.consumed) }}</td><td>{{ format(row.exported) }}</td><td>{{ format(row.curtailed) }}</td>
          <td>{{ format(row.saleRevenue + row.avoidedCost) }}</td><td>{{ format(row.npv) }}</td>
          <td>{{ row.irr === null ? '—' : format(row.irr * 100) + '%' }}</td><td>{{ row.payback === null ? '—' : format(row.payback) }}</td></tr></tbody>
      </table></div>
      <details v-for="row in result.scenarios" :key="row.mode">
        <summary>{{ scenarioLabels[row.mode] }}年度现金流</summary>
        <p>首年现货结算电量 {{ format(row.spotExposure) }} kWh · 售电收入 {{ format(row.saleRevenue) }} 元 · 节省电费 {{ format(row.avoidedCost) }} 元</p>
        <div class="pv-table"><table>
          <thead><tr><th>年份</th><th>净现金流（元）</th><th>累计（元）</th></tr></thead>
          <tbody><tr v-for="yearRow in row.cashFlow" :key="yearRow.year">
            <td>{{ yearRow.year }}</td><td>{{ format(yearRow.net) }}</td><td>{{ format(yearRow.cumulative) }}</td>
          </tr></tbody>
        </table></div>
        <div class="pv-table"><table>
          <thead><tr><th>敏感性因素</th><th>降低 10% 时 NPV（元）</th><th>提高 10% 时 NPV（元）</th></tr></thead>
          <tbody><tr v-for="factor in row.sensitivity" :key="factor.label">
            <td>{{ factor.label }}</td><td>{{ format(factor.low) }}</td><td>{{ format(factor.high) }}</td>
          </tr></tbody>
        </table></div>
      </details>
      <button type="button" class="btn btn--ghost" :disabled="stale" @click="download('pv-feasibility.json', JSON.stringify(result, null, 2), 'application/json')">导出输入与计算结果</button>
    </section>
  </dialog>
</template>

<style scoped>
.pv-study { width: min(960px, calc(100% - 2rem)); max-height: 88vh; padding: 1.5rem; border: 1px solid #334155; border-radius: 8px; background: #111d2a; color: #e8eff7; }
.pv-study::backdrop { background: #060c15ba; }
header { display: flex; justify-content: space-between; gap: 1rem; align-items: center; }
h2, h3 { margin: 0 0 .6rem; }
section { border-top: 1px solid #334155; margin-top: 1rem; padding-top: 1rem; }
label { display: inline-flex; flex-wrap: wrap; align-items: center; gap: .35rem; margin: .3rem; }
input { color: inherit; background: #0b1420; border: 1px solid #506176; border-radius: 4px; padding: .35rem; max-width: 100%; }
input[type=number] { width: 7rem; }
.pv-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); margin-bottom: .75rem; }
.pv-table { overflow: auto; margin-block: .75rem; }
table { border-collapse: collapse; width: 100%; }
th, td { padding: .45rem; border-bottom: 1px solid #334155; text-align: right; white-space: nowrap; }
th:first-child, td:first-child { text-align: left; }
.pv-error { color: #ffaeae; }
</style>
