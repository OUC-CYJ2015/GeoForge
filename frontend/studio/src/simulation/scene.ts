// Three.js 三维驾驶场景：高速/城市/乡村道路、交通流、天气与多视角相机
import * as THREE from 'three'
import type { ScenarioSpec } from './scenario'

interface TrafficUserData {
  index: number
  side: 0 | 1
}

const VIEW_MODES = ['第三人称', '引擎盖', '俯视', '跟车'] as const

export class DrivingScene {
  private canvas: HTMLCanvasElement
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(60, 1, 0.1, 4000)
  private world = new THREE.Group()

  private hemi!: THREE.HemisphereLight
  private sun!: THREE.DirectionalLight
  private sunTarget = new THREE.Object3D()

  private egoCar: THREE.Group | null = null
  private trafficObjects: THREE.Group[] = []
  private decorObjects: THREE.Object3D[] = []
  private eventObjects: THREE.Object3D[] = []

  private spec: ScenarioSpec | null = null
  private viewIndex = 0
  viewLabel: string = VIEW_MODES[0]

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping

    this.scene.add(this.world)
    this.setupLights()
    this.resize()
  }

  private setupLights() {
    this.hemi = new THREE.HemisphereLight(0xbbddff, 0x333a44, 0.6)
    this.scene.add(this.hemi)

    this.sun = new THREE.DirectionalLight(0xfff4e0, 1)
    this.sun.position.set(100, 150, 80)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(1024, 1024)
    this.sun.shadow.camera.near = 50
    this.sun.shadow.camera.far = 600
    this.sun.shadow.camera.left = -120
    this.sun.shadow.camera.right = 120
    this.sun.shadow.camera.top = 120
    this.sun.shadow.camera.bottom = -120
    this.scene.add(this.sun)
    this.scene.add(this.sunTarget)
    this.sun.target = this.sunTarget
  }

  resize() {
    const w = this.canvas.clientWidth || 1
    const h = this.canvas.clientHeight || 1
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  build(spec: ScenarioSpec) {
    this.spec = spec
    this.clearWorld()

    this.scene.background = new THREE.Color(spec.weather.sky)
    this.scene.fog = new THREE.FogExp2(spec.weather.fogColor, spec.weather.fogDensity)

    this.hemi.intensity = spec.weather.ambient * 0.7
    this.sun.intensity = spec.weather.ambient
    this.sun.color.setHex(spec.weather.sky).lerp(new THREE.Color(0xffffff), 0.4)

    this.buildGround()
    this.buildRoad()
    this.buildEgo()
    this.buildTraffic()
    this.buildEventObjects()
    this.buildEnvironment()
    this.setEgoPose(0, spec.egoLaneY, 0)
    this.updateCamera()
  }

  private clearWorld() {
    const all = [...this.trafficObjects, ...this.decorObjects, ...this.eventObjects]
    if (this.egoCar) all.push(this.egoCar)
    for (const obj of all) {
      this.world.remove(obj)
      obj.traverse((child) => {
        const mesh = child as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
      })
    }
    this.trafficObjects = []
    this.decorObjects = []
    this.eventObjects = []
    this.egoCar = null
  }

  private buildGround() {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(8000, 8000, 1, 1),
      new THREE.MeshStandardMaterial({ color: this.spec?.weather.ground ?? 0x4a6b3a, roughness: 1 }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.02
    ground.receiveShadow = true
    this.world.add(ground)
    this.decorObjects.push(ground)
  }

  private buildRoad() {
    const { preset } = this.spec!
    const lanes = preset.lanesPerSide * 2
    const totalWidth = preset.shoulderWidth * 2 + lanes * preset.laneWidth
    const L = preset.roadLength

    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(totalWidth, L),
      new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.9 }),
    )
    road.rotation.x = -Math.PI / 2
    road.position.y = 0.02
    road.receiveShadow = true
    this.world.add(road)
    this.decorObjects.push(road)

    this.buildRoadMarkings(preset, L)
    this.buildBarriers(preset, L)

    const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 1 })
    for (const side of [-1, 1]) {
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(preset.shoulderWidth, L), shoulderMat)
      sh.rotation.x = -Math.PI / 2
      sh.position.set(side * (totalWidth / 2 - preset.shoulderWidth / 2), 0.03, 0)
      this.world.add(sh)
      this.decorObjects.push(sh)
    }
  }

  private buildRoadMarkings(preset: ScenarioSpec['preset'], L: number) {
    const { laneWidth, lanesPerSide } = preset
    const lineMatYellow = new THREE.MeshBasicMaterial({ color: 0xffe066 })
    const lineMatWhite = new THREE.MeshBasicMaterial({ color: 0xf5f5f5 })

    const centerLine = new THREE.Mesh(new THREE.PlaneGeometry(0.25, L), lineMatYellow)
    centerLine.rotation.x = -Math.PI / 2
    centerLine.position.y = 0.05
    this.world.add(centerLine)
    this.decorObjects.push(centerLine)

    const dashLen = 6
    const gap = 6
    const period = dashLen + gap
    const dashGeom = new THREE.PlaneGeometry(0.2, dashLen)
    const dashCount = Math.floor(L / period)

    for (let side = -1; side <= 1; side += 2) {
      for (let lane = 1; lane < lanesPerSide; lane++) {
        const x = side * laneWidth * lane
        for (let d = 0; d < dashCount; d++) {
          const dash = new THREE.Mesh(dashGeom, lineMatWhite)
          dash.rotation.x = -Math.PI / 2
          dash.position.set(x, 0.05, -L / 2 + d * period + period / 2)
          this.world.add(dash)
          this.decorObjects.push(dash)
        }
      }
    }
  }

  private buildBarriers(preset: ScenarioSpec['preset'], L: number) {
    const totalWidth = preset.shoulderWidth * 2 + preset.lanesPerSide * 2 * preset.laneWidth
    const h = 1
    const mat = new THREE.MeshStandardMaterial({ color: 0x2e8b57, roughness: 0.7 })
    const postGeom = new THREE.BoxGeometry(0.15, 0.8, 0.15)

    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.3, h, L), mat)
      rail.position.set(side * (totalWidth / 2 + 0.3), h / 2, 0)
      rail.castShadow = true
      rail.receiveShadow = true
      this.world.add(rail)
      this.decorObjects.push(rail)

      for (let z = -L / 2; z < L / 2; z += 20) {
        const post = new THREE.Mesh(postGeom, mat)
        post.position.set(side * (totalWidth / 2 + 0.3), 0.4, z)
        this.world.add(post)
        this.decorObjects.push(post)
      }
    }
  }

  private buildEgo() {
    const car = this.buildCar(0x1565c0, false, true)
    this.egoCar = car
    this.world.add(car)
  }

  private buildCar(color: number, isTruck: boolean, isEgo: boolean): THREE.Group {
    const group = new THREE.Group()

    if (isTruck) {
      const cab = new THREE.Mesh(
        new THREE.BoxGeometry(2.2, 2, 3),
        new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.4 }),
      )
      cab.position.set(0, 1, 2.2)
      cab.castShadow = true
      group.add(cab)

      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 3, 6),
        new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 }),
      )
      body.position.set(0, 1.5, -1)
      body.castShadow = true
      group.add(body)
      this.addWheels(group, [0.75, -0.75], [2.2, -2.2])
    } else {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.8, 4.5),
        new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.5 }),
      )
      body.position.set(0, 0.8, 0)
      body.castShadow = true
      group.add(body)

      const cabin = new THREE.Mesh(
        new THREE.BoxGeometry(1.6, 0.7, 2.2),
        new THREE.MeshStandardMaterial({ color: 0x1a1a2e, roughness: 0.1, metalness: 0.7, transparent: true, opacity: 0.7 }),
      )
      cabin.position.set(0, 1.55, 0.1)
      cabin.castShadow = true
      group.add(cabin)

      if (isEgo) {
        const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffcc, emissiveIntensity: 1.2 })
        const tailMat = new THREE.MeshStandardMaterial({ color: 0xff3333, emissive: 0xff3333, emissiveIntensity: 0.8 })
        for (const x of [-0.6, 0.6]) {
          const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.1), headMat)
          head.position.set(x, 0.85, 2.25)
          group.add(head)
          const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.1), tailMat)
          tail.position.set(x, 0.85, -2.25)
          group.add(tail)
        }
      }

      this.addWheels(group, [0.75, -0.75], [1.5, -1.5])
    }

    return group
  }

  private addWheels(group: THREE.Group, xs: number[], zs: number[]) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.9 })
    const geom = new THREE.CylinderGeometry(0.45, 0.45, 0.28, 16)
    for (const z of zs) {
      for (const x of xs) {
        const wheel = new THREE.Mesh(geom, mat)
        wheel.rotation.z = Math.PI / 2
        wheel.position.set(x, 0.45, z)
        group.add(wheel)
      }
    }
  }

  private buildTraffic() {
    const { preset, traffic } = this.spec!
    traffic.forEach((v, index) => {
      const car = this.buildCar(v.color, v.isTruck, false)
      car.position.set(v.y, 0, -v.x + preset.roadLength / 2)
      if (v.side === 1) car.rotation.y = Math.PI
      car.userData = { index, side: v.side } satisfies TrafficUserData
      this.world.add(car)
      this.trafficObjects.push(car)
    })
  }

  private buildEventObjects() {
    const event = this.spec!.specialEvent
    if (!event) return
    const z = -event.triggerX + this.spec!.preset.roadLength / 2

    if (event.type === 'obstacle') {
      const obs = new THREE.Mesh(
        new THREE.BoxGeometry(event.obsSize ?? 1.5, 0.6, event.obsSize ?? 1.5),
        new THREE.MeshStandardMaterial({ color: 0xff9800, roughness: 0.6 }),
      )
      obs.position.set(event.triggerY, 0.3, z)
      obs.castShadow = true
      this.world.add(obs)
      this.eventObjects.push(obs)
    } else if (event.type === 'construction') {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffd93d, emissive: 0xffaa00, emissiveIntensity: 0.3 })
      const count = Math.floor((event.length ?? 40) / 2)
      for (let i = 0; i < count; i++) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.8, 8), mat)
        cone.position.set(event.triggerY, 0.4, z + i * 2)
        this.world.add(cone)
        this.eventObjects.push(cone)
      }
    } else {
      // 其它事件用锥桶标识触发点，便于评价时定位
      const marker = new THREE.Mesh(
        new THREE.ConeGeometry(0.35, 1, 10),
        new THREE.MeshStandardMaterial({ color: 0xff6b6b, emissive: 0xff3333, emissiveIntensity: 0.35 }),
      )
      marker.position.set(event.triggerY, 0.5, z)
      this.world.add(marker)
      this.eventObjects.push(marker)
    }
  }

  private buildEnvironment() {
    const { preset } = this.spec!
    const L = preset.roadLength
    const totalWidth = preset.shoulderWidth * 2 + preset.lanesPerSide * 2 * preset.laneWidth

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4423 })
    const leavesMat = new THREE.MeshStandardMaterial({ color: 0x2d5a27 })
    const trunkGeom = new THREE.CylinderGeometry(0.2, 0.3, 2, 6)
    const leavesGeom = new THREE.ConeGeometry(1.5, 3, 8)
    const spacing = Math.max(22, L / 120)

    for (let z = -L / 2; z < L / 2; z += spacing) {
      const offset = totalWidth / 2 + 6
      for (const x of [-offset, offset]) {
        const trunk = new THREE.Mesh(trunkGeom, trunkMat)
        trunk.position.set(x, 1, z)
        const leaves = new THREE.Mesh(leavesGeom, leavesMat)
        leaves.position.set(x, 3.5, z)
        this.world.add(trunk, leaves)
        this.decorObjects.push(trunk, leaves)
      }
    }
  }

  setEgoPose(x: number, y: number, heading = 0) {
    if (!this.egoCar || !this.spec) return
    this.egoCar.position.set(y, 0, -x + this.spec.preset.roadLength / 2)
    this.egoCar.rotation.y = -heading
  }

  /** 引擎推进交通流后同步世界坐标 */
  syncTraffic() {
    if (!this.spec) return
    const { preset, traffic } = this.spec
    for (const obj of this.trafficObjects) {
      const u = obj.userData as TrafficUserData
      const v = traffic[u.index]
      if (!v) continue
      obj.position.z = -v.x + preset.roadLength / 2
    }
  }

  updateEvents(dtSim: number) {
    for (const obj of this.eventObjects) {
      obj.rotation.y += dtSim * 0.5
    }
  }

  switchView(): string {
    this.viewIndex = (this.viewIndex + 1) % VIEW_MODES.length
    this.viewLabel = VIEW_MODES[this.viewIndex]
    return this.viewLabel
  }

  updateCamera() {
    if (!this.egoCar) return
    const pos = this.egoCar.position
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.egoCar.quaternion)
    const up = new THREE.Vector3(0, 1, 0)

    let camPos: THREE.Vector3
    let lookAt: THREE.Vector3

    switch (this.viewIndex) {
      case 1:
        camPos = pos.clone().add(forward.clone().multiplyScalar(1.2)).add(up.clone().multiplyScalar(1.4))
        lookAt = pos.clone().add(forward.clone().multiplyScalar(20))
        break
      case 2:
        camPos = pos.clone().add(up.clone().multiplyScalar(40))
        lookAt = pos.clone()
        break
      case 3:
        camPos = pos.clone().add(forward.clone().multiplyScalar(-5)).add(up.clone().multiplyScalar(1.8))
        lookAt = pos.clone().add(forward.clone().multiplyScalar(8))
        break
      default:
        camPos = pos.clone().add(forward.clone().multiplyScalar(-8)).add(up.clone().multiplyScalar(3.5))
        lookAt = pos.clone().add(forward.clone().multiplyScalar(4))
    }

    this.camera.position.lerp(camPos, 0.15)
    this.camera.lookAt(lookAt)

    this.sun.position.set(pos.x + 90, 150, pos.z + 70)
    this.sunTarget.position.copy(pos)
  }

  render() {
    this.renderer.render(this.scene, this.camera)
  }

  dispose() {
    this.clearWorld()
    this.scene.clear()
    this.renderer.dispose()
  }
}
