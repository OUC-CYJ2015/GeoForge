import { clamp } from '@/lib/geo'

/**
 * 地形自阴影（太阳方向射线步进）。
 *
 * 对每个网格顶点沿太阳水平方向步进采样高程场：若前方地形高于视线射线，则该点处于阴影中。
 * 结果烘焙成 0（全阴影）~ 1（全日照）的顶点属性，由地形着色器调制直射光，天光不受影响。
 *
 * 性能：先在 stride 抽稀的粗网格上求解（默认 2 → 顶点数 1/4），再双线性上采样回全网格；
 * 低太阳高度角时步进距离长，步数上限压到 64，单次重算控制在 100 ms 量级。
 *
 * 说明：这是屏幕无关的「烘焙式」阴影，成本只随太阳角变化时一次性付出；不做阴影贴图，
 * 因此没有严格意义的软阴影与半影，只求地形起伏的明暗关系成立（方案级预览足够）。
 */
export interface SunShadowInput {
  /** 顶点位置（x 东 / y 上 / z 南，米） */
  positions: Float32Array
  grid: number
  widthM: number
  heightM: number
  /** 太阳方向（世界系，需归一化） */
  sunX: number
  sunY: number
  sunZ: number
  /** 抽稀步长（1 = 全分辨率） */
  stride?: number
  /** 采样步长倍数（相对网格边长） */
  stepFactor?: number
  /** 最大步进距离（米） */
  maxDistanceM?: number
}

export function computeTerrainShadow(input: SunShadowInput): Float32Array {
  const { positions, grid, widthM, heightM } = input
  const out = new Float32Array(grid * grid).fill(1)

  const hLen = Math.hypot(input.sunX, input.sunZ)
  // 太阳贴地或落到地平线以下：整场视为阴影（仅剩天光）
  if (input.sunY <= 0.015 || hLen < 1e-5) {
    out.fill(0)
    return out
  }

  const stride = Math.max(1, Math.round(input.stride ?? (grid >= 200 ? 2 : 1)))
  const dx = widthM / (grid - 1)
  const dz = heightM / (grid - 1)
  const cell = Math.max(dx, dz) * stride
  const step = cell * (input.stepFactor ?? 2.4)
  const maxDist = input.maxDistanceM ?? Math.min(widthM, heightM) * 0.55
  const steps = clamp(Math.ceil(maxDist / step), 8, 64)
  const tanSun = input.sunY / hLen
  const dirX = input.sunX / hLen
  const dirZ = input.sunZ / hLen

  const heightAt = (x: number, z: number) => {
    const fi = clamp((x + widthM / 2) / dx, 0, grid - 1.001)
    const fj = clamp((z + heightM / 2) / dz, 0, grid - 1.001)
    const i0 = fi | 0
    const j0 = fj | 0
    const tx = fi - i0
    const tz = fj - j0
    const a = positions[(j0 * grid + i0) * 3 + 1]
    const b = positions[(j0 * grid + i0 + 1) * 3 + 1]
    const c = positions[((j0 + 1) * grid + i0) * 3 + 1]
    const d = positions[((j0 + 1) * grid + i0 + 1) * 3 + 1]
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz
  }

  const coarseCount = Math.floor((grid - 1) / stride) + 1
  const coarse = new Float32Array(coarseCount * coarseCount)

  for (let cj = 0; cj < coarseCount; cj++) {
    const j = Math.min(grid - 1, cj * stride)
    const z0 = -heightM / 2 + j * dz
    for (let ci = 0; ci < coarseCount; ci++) {
      const i = Math.min(grid - 1, ci * stride)
      const x0 = -widthM / 2 + i * dx
      const h0 = positions[(j * grid + i) * 3 + 1]
      let shade = 1
      for (let k = 1; k <= steps; k++) {
        const t = k * step
        const sx = x0 + dirX * t
        const sz = z0 + dirZ * t
        if (sx < -widthM / 2 || sx > widthM / 2 || sz < -heightM / 2 || sz > heightM / 2) break
        const ray = h0 + tanSun * t
        const diff = heightAt(sx, sz) - ray
        if (diff > 2) {
          const near = clamp(1 - t / (maxDist * 1.2), 0.35, 1)
          shade = 1 - clamp(diff / 45 + 0.7, 0.7, 1) * near
          break
        }
      }
      coarse[cj * coarseCount + ci] = shade
    }
  }

  if (stride === 1 && coarseCount === grid) return coarse

  // 上采样：双线性
  for (let j = 0; j < grid; j++) {
    const fj = clamp(j / stride, 0, coarseCount - 1.001)
    const j0 = fj | 0
    const tz = fj - j0
    for (let i = 0; i < grid; i++) {
      const fi = clamp(i / stride, 0, coarseCount - 1.001)
      const i0 = fi | 0
      const tx = fi - i0
      const a = coarse[j0 * coarseCount + i0]
      const b = coarse[j0 * coarseCount + i0 + 1]
      const c = coarse[(j0 + 1) * coarseCount + i0]
      const d = coarse[(j0 + 1) * coarseCount + i0 + 1]
      out[j * grid + i] = (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz
    }
  }
  return out
}
