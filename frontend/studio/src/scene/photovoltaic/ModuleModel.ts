import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// Local +X runs across the panel, +Y toward the upper edge and +Z toward the glass.
// The origin is the lower-edge midpoint on the rear face.
export const moduleSize = { width: 1.722, height: 1.134, thickness: 0.035 } as const

const glassRise = 0.002
const frameWidth = 0.022
const columns = 12
const rows = 6
const gap = 0.004
const { width, height, thickness } = moduleSize
const aperture = { width: width - 2 * frameWidth, height: height - 2 * frameWidth }
const cellWidth = (aperture.width - (columns + 1) * gap) / columns
const cellHeight = (aperture.height - (rows + 1) * gap) / rows

function canvasLayer(w: number, h: number) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法初始化光伏纹理画布')
  return { canvas, context }
}

function cellTextures(maxAnisotropy: number) {
  const w = 2048, h = 1344
  const color = canvasLayer(w, h)
  const bump = canvasLayer(w, h)
  const roughness = canvasLayer(w, h)
  color.context.fillStyle = '#101721'
  bump.context.fillStyle = '#707070'
  roughness.context.fillStyle = '#aaa'
  for (const { context } of [color, bump, roughness]) context.fillRect(0, 0, w, h)

  let state = 32
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = (gap + col * (cellWidth + gap)) / aperture.width * w
      const y = (gap + row * (cellHeight + gap)) / aperture.height * h
      const cw = cellWidth / aperture.width * w, ch = cellHeight / aperture.height * h
      const blue = 64 + Math.round(random() * 16)
      color.context.fillStyle = `rgb(24, ${blue - 24}, ${blue})`
      bump.context.fillStyle = '#898989'
      roughness.context.fillStyle = '#565656'
      for (const { context } of [color, bump, roughness]) context.fillRect(x, y, cw, ch)

      for (let grain = 0; grain < 35; grain++) {
        const gx = x + random() * (cw - 12)
        const gy = y + random() * (ch - 12)
        const spread = 2 + random() * 10
        color.context.fillStyle = random() > 0.5 ? '#8bb8df24' : '#050d3029'
        bump.context.fillStyle = random() > 0.5 ? '#949494' : '#818181'
        roughness.context.fillStyle = random() > 0.5 ? '#5c5c5c' : '#505050'
        for (const { context } of [color, bump, roughness]) {
          context.beginPath()
          context.moveTo(gx, gy)
          context.lineTo(gx + spread, gy + spread * 0.45)
          context.lineTo(gx + spread * 0.25, gy + spread)
          context.fill()
        }
      }
      color.context.fillStyle = '#b2c6d570'
      bump.context.fillStyle = '#9a9a9a'
      for (let i = 1; i < 31; i++) {
        const finger = y + ch * i / 31
        color.context.fillRect(x, finger, cw, 0.85)
        bump.context.fillRect(x, finger, cw, 0.85)
      }
      for (const fraction of [0.2, 0.5, 0.8]) {
        const ribbon = x + cw * fraction
        color.context.fillStyle = '#a1acb4'
        bump.context.fillStyle = '#adadad'
        roughness.context.fillStyle = '#444'
        for (const { context } of [color, bump, roughness]) context.fillRect(ribbon, y, 1.8, ch)
        color.context.fillStyle = '#b6bec7'
        color.context.fillRect(ribbon, y + ch, 1.8, gap / aperture.height * h)
      }
    }
  }

  const textures = [color, bump, roughness].map(({ canvas }) => {
    const texture = new THREE.CanvasTexture(canvas)
    texture.anisotropy = Math.min(8, maxAnisotropy)
    return texture
  })
  textures[0].colorSpace = THREE.SRGBColorSpace
  return { color: textures[0], bump: textures[1], roughness: textures[2] }
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z)

function frameGeometry() {
  // Cross-section coordinates are inward distance and depth above the rear face.
  // The open slot faces the aperture and seats the laminate. Cut corners provide the bevels.
  const section = [
    [0.0015, 0], [0.018, 0], [0.020, 0.002], [0.020, 0.007],
    [0.007, 0.007], [0.0055, 0.0085], [0.0055, 0.025], [0.007, 0.027],
    [frameWidth, 0.027], [frameWidth, 0.0315], [0.0205, thickness - glassRise],
    [0.0015, thickness - glassRise], [0, 0.0315], [0, 0.0015],
  ]
  const shape = new THREE.Shape(section.map(([x, y]) => new THREE.Vector2(x, y)))
  const rail = (length: number, x: number, y: number, rotation: number) => {
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, steps: 1 })
    const positions = geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const inset = positions.getX(i)
      const depth = positions.getY(i)
      const along = positions.getZ(i) === 0 ? inset : length - inset
      positions.setXYZ(i, along, inset, depth)
    }
    geometry.computeVertexNormals()
    return geometry.rotateZ(rotation).translate(x, y, 0)
  }
  return mergeParts([
    rail(width, -width / 2, 0, 0),
    rail(height, width / 2, 0, Math.PI / 2),
    rail(width, width / 2, height, Math.PI),
    rail(height, -width / 2, height, -Math.PI / 2),
  ])
}

function mergeParts(parts: THREE.BufferGeometry[]) {
  const geometry = mergeGeometries(parts)
  parts.forEach(part => part.dispose())
  if (!geometry) throw new Error('组件几何合并失败')
  return geometry
}

function cellGeometry() {
  const gapSurface = new THREE.PlaneGeometry(aperture.width, aperture.height)
    .translate(0, height / 2, thickness - 0.0045)
  const parts = [gapSurface]
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const left = gap + column * (cellWidth + gap)
      const top = gap + row * (cellHeight + gap)
      const plane = new THREE.PlaneGeometry(cellWidth, cellHeight)
      const uv = plane.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (left + uv.getX(i) * cellWidth) / aperture.width,
          1 - (top + (1 - uv.getY(i)) * cellHeight) / aperture.height)
      }
      plane.translate(left + cellWidth / 2 - aperture.width / 2,
        height / 2 + aperture.height / 2 - top - cellHeight / 2, thickness - 0.004)
      parts.push(plane)
    }
  }
  return mergeParts(parts)
}

export interface ModulePart {
  geometry: THREE.BufferGeometry
  material: THREE.Material
  castsShadow: boolean
}

export function createModuleModel(maxAnisotropy: number, includeDetail = true) {
  const textures = cellTextures(maxAnisotropy)
  const aluminum = new THREE.MeshStandardMaterial({ color: 0xa7b4bd, metalness: 0.82, roughness: 0.29 })
  const backing = new THREE.MeshStandardMaterial({ color: 0x242b32, roughness: 0.78 })
  const silicon = new THREE.MeshPhysicalMaterial({
    map: textures.color, bumpMap: textures.bump, bumpScale: 0.00008,
    roughnessMap: textures.roughness, roughness: 0.85, metalness: 0.19,
    clearcoat: 0.48, clearcoatRoughness: 0.17,
  })
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xb7d4e7, transparent: true, opacity: 0.15, depthWrite: false,
    roughness: 0.1, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.08,
    side: THREE.DoubleSide,
  })
  const front = (z: number) => new THREE.PlaneGeometry(aperture.width, aperture.height).translate(0, height / 2, z)
  const part = (geometry: THREE.BufferGeometry, material: THREE.Material, castsShadow = true): ModulePart =>
    ({ geometry, material, castsShadow })

  const detailed = includeDetail ? [
    part(frameGeometry(), aluminum),
    part(mergeParts([
      box(aperture.width, aperture.height, 0.005, 0, height / 2, 0.0085),
      ...[-0.24, 0, 0.24].flatMap(x => [
        box(0.10, 0.057, 0.006, x, height * 0.76, 0.003),
        box(0.073, 0.041, 0.003, x, height * 0.76, 0.0015),
      ]),
    ]), backing),
    part(cellGeometry(), silicon, false),
    part(front(thickness), glass, false),
  ] : []

  const liteFrame = mergeParts([
    box(width, frameWidth, thickness - glassRise, 0, frameWidth / 2, (thickness - glassRise) / 2),
    box(width, frameWidth, thickness - glassRise, 0, height - frameWidth / 2, (thickness - glassRise) / 2),
    ...[-1, 1].map(side => box(frameWidth, aperture.height, thickness - glassRise,
      side * (width - frameWidth) / 2, height / 2, (thickness - glassRise) / 2)),
  ])
  const lite = [
    part(liteFrame, aluminum),
    part(box(aperture.width, aperture.height, 0.025, 0, height / 2, 0.0125), backing),
    part(front(thickness), silicon, false),
  ]
  return {
    detailed,
    lite,
    dispose() {
      for (const { geometry } of [...detailed, ...lite]) geometry.dispose()
      for (const material of [aluminum, backing, silicon, glass]) material.dispose()
      for (const texture of Object.values(textures)) texture.dispose()
    },
  }
}
