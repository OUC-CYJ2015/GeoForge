import * as THREE from 'three'
import { EffectPass } from 'postprocessing'
import {
  AerialPerspectiveEffect,
  PrecomputedTexturesLoader,
  getSunLightColor,
  type PrecomputedTextures,
} from '@takram/three-atmosphere'
import { CloudsEffect } from '@takram/three-clouds'
import { DataTextureLoader, parseUint8Array, STBNLoader } from '@takram/three-geospatial'
import type { WorldFrame } from './weather'

/**
 * 物理大气 + 体积云背景。
 *
 * 取自参考工程 F:\ThreeJS\vue3-threejs\src\components\water\VolumetricSky.ts 的做法：
 * 1. CloudsEffect（体积云）与 AerialPerspectiveEffect（大气透视）组成一个离屏 EffectPass，
 *    在空深度下渲染出「纯天空」的线性 HDR 图像；
 * 2. 主场景放一个全屏四边形，用屏幕 UV 采样该图作为背景；
 * 3. 地形片元着色器同样按屏幕 UV 取该图做大气雾，远端地形自然融入天际线。
 *
 * 预计算散射纹理来自 /takram 静态资源（与参考工程同源，未做任何改写）。
 */

const ASSETS = '/takram'

const QUALITY_SCALE = { low: 0.55, medium: 0.75, high: 0.9 } as const
export type SkyQuality = keyof typeof QUALITY_SCALE

const backgroundVertex = /* glsl */ `
  varying vec2 vSkyUV;
  void main() {
    vSkyUV = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`

/** 天空辐亮度：HDR → 曝光；夜间保留一点环境光以免死黑 */
const skyRadiance = /* glsl */ `
  vec3 resolveSky(vec3 radiance, float daylight, float exposure) {
    return radiance * exposure + vec3(0.0016, 0.0032, 0.0075) * (1.0 - daylight);
  }
`

class SkyPass {
  readonly clouds: CloudsEffect
  readonly atmosphere: AerialPerspectiveEffect
  private readonly pass: EffectPass
  readonly input: THREE.WebGLRenderTarget
  readonly output: THREE.WebGLRenderTarget

  constructor(camera: THREE.Camera, frame: WorldFrame) {
    this.clouds = new CloudsEffect(camera)
    this.atmosphere = new AerialPerspectiveEffect(camera, {
      sky: true,
      sunLight: false,
      skyLight: false,
    })
    this.clouds.worldToECEFMatrix.copy(frame.worldToECEF)
    this.atmosphere.worldToECEFMatrix.copy(frame.worldToECEF)
    this.clouds.events.addEventListener('change', () => {
      this.atmosphere.overlay = this.clouds.atmosphereOverlay
      this.atmosphere.shadowLength = this.clouds.atmosphereShadowLength
    })
    this.input = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
    this.output = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
    })
    this.input.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType)
    this.pass = new EffectPass(camera, this.clouds, this.atmosphere)
    this.pass.renderToScreen = false
    this.pass.encodeOutput = false
    this.pass.fullscreenMaterial.toneMapped = false
    this.pass.setDepthTexture(this.input.depthTexture)
  }

  initialize(renderer: THREE.WebGLRenderer, textures: CloudTextures) {
    Object.assign(this.clouds, textures.atmosphere, {
      localWeatherTexture: textures.weather,
      shapeTexture: textures.shape,
      shapeDetailTexture: textures.detail,
      turbulenceTexture: textures.turbulence,
      stbnTexture: textures.noise,
    })
    Object.assign(this.atmosphere, textures.atmosphere, { stbnTexture: textures.noise })
    this.pass.initialize(renderer, false, THREE.HalfFloatType)
  }

  setSize(width: number, height: number) {
    this.input.setSize(width, height)
    this.output.setSize(width, height)
    this.pass.setSize(width, height)
  }

  render(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    sun: THREE.Vector3,
    moon: THREE.Vector3,
    coverage: number,
    time: number,
  ) {
    this.pass.mainCamera = camera
    this.clouds.sunDirection.copy(sun)
    this.atmosphere.sunDirection.copy(sun)
    this.atmosphere.moonDirection.copy(moon)
    this.clouds.coverage = coverage
    // 云的天气平流：按秒计（time 为毫秒），约 0.004 UV/s，云图完整走完约 4 分钟
    this.clouds.localWeatherOffset.set(time * 0.000004, 0)
    renderer.setRenderTarget(this.input)
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, true, false)
    this.pass.render(renderer, this.input, this.output, 0, false)
  }

  dispose() {
    this.pass.dispose()
    this.input.depthTexture?.dispose()
    this.input.dispose()
    this.output.dispose()
  }
}

interface CloudTextures {
  atmosphere: PrecomputedTextures
  weather: THREE.Texture
  shape: THREE.Data3DTexture
  detail: THREE.Data3DTexture
  turbulence: THREE.Texture
  noise: THREE.Texture
}

export class WorldSky {
  /** 挂在主场景里的背景四边形 */
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  readonly ready: Promise<void>
  quality: SkyQuality = 'medium'
  haze = true
  exposure = 9

  private readonly view: SkyPass
  private readonly frame: WorldFrame
  private readonly assets = new Set<THREE.Texture>()
  private readonly sun = new THREE.Vector3()
  private readonly moon = new THREE.Vector3()
  private readonly previousCamera = new THREE.Matrix4()
  private readonly transmittance = new THREE.Color(1, 0.96, 0.89)
  private width = 1
  private height = 1
  private loaded = false
  private disposed = false
  private dirty = true
  private coverage = 0.4
  private daylight = 0.8
  private lastTime = -1
  private settleFrames = 24

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly camera: THREE.PerspectiveCamera,
    frame: WorldFrame,
  ) {
    this.frame = frame
    this.view = new SkyPass(camera, frame)

    const material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      toneMapped: true,
      uniforms: {
        uViewSky: { value: this.view.output.texture },
        uDaylight: { value: this.daylight },
        uExposure: { value: this.exposure },
      },
      vertexShader: backgroundVertex,
      fragmentShader: /* glsl */ `
        uniform sampler2D uViewSky;
        uniform float uDaylight;
        uniform float uExposure;
        varying vec2 vSkyUV;
        ${skyRadiance}
        void main() {
          vec3 color = resolveSky(texture2D(uViewSky, vSkyUV).rgb, uDaylight, uExposure);
          gl_FragColor = vec4(color, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    })
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -100
    this.mesh.name = '世界大气背景'
    this.configure('medium')
    this.ready = this.loadAssets()
  }

  get texture() {
    return this.view.output.texture
  }

  get isReady() {
    return this.loaded
  }

  private own<T extends THREE.Texture>(texture: T): T {
    if (this.disposed) texture.dispose()
    else this.assets.add(texture)
    return texture
  }

  private async loadAssets() {
    const load2D = async (name: string) => {
      const texture = this.own(await new THREE.TextureLoader().loadAsync(`${ASSETS}/clouds/${name}`))
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.colorSpace = THREE.NoColorSpace
      texture.needsUpdate = true
      return texture
    }
    const load3D = async (name: string, size: number) =>
      this.own(
        await new DataTextureLoader(THREE.Data3DTexture, parseUint8Array, {
          width: size,
          height: size,
          depth: size,
          format: THREE.RedFormat,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.RepeatWrapping,
          wrapT: THREE.RepeatWrapping,
          wrapR: THREE.RepeatWrapping,
        }).loadAsync(`${ASSETS}/clouds/${name}`),
      )

    const precomputed = new Promise<PrecomputedTextures>((resolve, reject) => {
      const textures = new PrecomputedTexturesLoader()
        .setType(this.renderer)
        .load(`${ASSETS}/atmosphere`, resolve, undefined, reject)
      Object.values(textures).forEach((texture) => {
        if (texture instanceof THREE.Texture) this.own(texture)
      })
    })

    const [atmosphere, weather, shape, detail, turbulence, noise] = await Promise.all([
      precomputed,
      load2D('local_weather.png'),
      load3D('shape.bin', 128),
      load3D('shape_detail.bin', 32),
      load2D('turbulence.png'),
      new STBNLoader().loadAsync(`${ASSETS}/core/stbn.bin`).then((t) => this.own(t)),
    ])
    if (this.disposed) return
    const textures: CloudTextures = { atmosphere, weather, shape, detail, turbulence, noise }
    this.view.initialize(this.renderer, textures)
    this.loaded = true
    this.dirty = true
  }

  configure(quality: SkyQuality) {
    this.quality = quality
    const preset = quality === 'low' ? 'low' : quality === 'medium' ? 'medium' : 'high'
    this.view.clouds.qualityPreset = preset as any
    this.view.clouds.temporalUpscale = true
    this.view.clouds.haze = this.haze
    this.setSize(this.width, this.height)
  }

  setSize(width: number, height: number) {
    this.width = width
    this.height = height
    const scale = QUALITY_SCALE[this.quality]
    this.view.setSize(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    )
    this.dirty = true
  }

  setLighting(sunDirection: THREE.Vector3, coverage: number, daylight: number, haze = this.haze) {
    this.sun.copy(sunDirection).transformDirection(this.frame.worldToECEF)
    this.moon.copy(this.sun).negate()
    if (coverage !== this.coverage || daylight !== this.daylight || haze !== this.haze) this.dirty = true
    this.coverage = coverage
    this.daylight = daylight
    this.haze = haze
    this.view.clouds.haze = haze
    this.mesh.material.uniforms.uDaylight.value = daylight
    this.mesh.material.uniforms.uExposure.value = this.exposure
  }

  /** 太阳直射光颜色（经大气透射率），供地形平行光使用 */
  sunLightColor(result: THREE.Color) {
    const texture = this.view.atmosphere.transmittanceTexture
    return texture
      ? getSunLightColor(texture, this.frame.origin, this.sun, result)
      : result.setRGB(1, 0.96, 0.89)
  }

  update(time: number, force = false) {
    if (!this.loaded || this.disposed) return
    this.camera.updateMatrixWorld()
    const cameraChanged = !this.previousCamera.equals(this.camera.matrixWorld)
    if (force || this.dirty || cameraChanged || time !== this.lastTime) this.settleFrames = 24
    if (this.settleFrames <= 0) return
    this.settleFrames--

    const renderer = this.renderer
    const target = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace()
    const mip = renderer.getActiveMipmapLevel()
    const alpha = renderer.getClearAlpha()
    const clearColor = new THREE.Color()
    renderer.getClearColor(clearColor)
    const viewport = renderer.getViewport(new THREE.Vector4())

    try {
      this.view.render(renderer, this.camera, this.sun, this.moon, this.coverage, time)
      this.previousCamera.copy(this.camera.matrixWorld)
      this.lastTime = time
      this.dirty = false
    } finally {
      renderer.setRenderTarget(target, face, mip)
      renderer.setClearColor(clearColor, alpha)
      renderer.setViewport(viewport)
    }
  }

  dispose() {
    this.disposed = true
    this.view.dispose()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.assets.forEach((texture) => texture.dispose())
    this.assets.clear()
  }
}
