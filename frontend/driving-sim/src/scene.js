// scene.js - Three.js 三维驾驶场景渲染
import * as THREE from 'three';

export class DrivingScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.scenario = null;

    // 相机视角模式
    this.viewModes = ['第三人称', '引擎盖', '俯视', '跟车'];
    this.viewIndex = 0;

    // 场景对象
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    // 世界容器
    this.world = new THREE.Group();
    this.scene.add(this.world);

    // 资源缓存
    this.egoCar = null;
    this.trafficObjects = [];
    this.decorObjects = [];
    this.eventObjects = [];

    // 主车状态（供外部读写）
    this.egoState = { x: 0, y: 0, heading: 0, speed: 0 };

    // 初始化
    this._setupLights();
    this._setupResize();
    this.resize();
  }

  /** 设置基础灯光 */
  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xbbddff, 0x333a44, 0.6);
    this.scene.add(hemi);
    this.lightHemi = hemi;

    const dir = new THREE.DirectionalLight(0xfff4e0, 1.0);
    dir.position.set(100, 150, 80);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 50;
    dir.shadow.camera.far = 500;
    dir.shadow.camera.left = -150;
    dir.shadow.camera.right = 150;
    dir.shadow.camera.top = 150;
    dir.shadow.camera.bottom = -150;
    this.scene.add(dir);
    this.lightSun = dir;
  }

  _setupResize() {
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** 根据工况重建场景 */
  build(scenario) {
    this.scenario = scenario;
    this._clearWorld();

    // 天空 / 雾
    this.scene.background = new THREE.Color(scenario.weather.sky);
    this.scene.fog = new THREE.FogExp2(scenario.weather.fogColor, scenario.weather.fogDensity);

    // 夜间环境光更暗
    this.lightHemi.intensity = scenario.weather.ambient * 0.7;
    this.lightSun.intensity = scenario.weather.ambient;
    this.lightSun.color.setHex(scenario.weather.sky).lerp(new THREE.Color(0xffffff), 0.4);

    this._buildGround();
    this._buildRoad();
    this._buildEgo();
    this._buildTraffic();
    this._buildEventObjects();
    this._buildEnvironment();
  }

  _clearWorld() {
    [...this.trafficObjects, ...this.decorObjects, ...this.eventObjects].forEach(o => this.world.remove(o));
    this.trafficObjects = [];
    this.decorObjects = [];
    this.eventObjects = [];
    if (this.egoCar) { this.world.remove(this.egoCar); this.egoCar = null; }
  }

  /** 大地 */
  _buildGround() {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(8000, 8000, 80, 80),
      new THREE.MeshStandardMaterial({ color: 0x4a6b3a, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = 'ground';
    this.world.add(ground);
    this.decorObjects.push(ground);
  }

  /** 高速公路 */
  _buildRoad() {
    const { preset } = this.scenario;
    const lanes = preset.lanesPerSide * 2;
    const totalWidth = preset.shoulderWidth * 2 + lanes * preset.laneWidth;
    const L = preset.roadLength;

    const roadMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.9 });
    const road = new THREE.Mesh(new THREE.PlaneGeometry(totalWidth, L), roadMat);
    road.rotation.x = -Math.PI / 2;
    road.receiveShadow = true;
    this.world.add(road);
    this.decorObjects.push(road);

    // 车道线（中央黄线 + 车道分隔白虚线）
    this._buildRoadMarkings(preset, L);

    // 路肩护栏
    this._buildBarriers(preset, L);

    // 路面高亮
    const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 1 });
    [-1, 1].forEach(side => {
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(preset.shoulderWidth, L), shoulderMat);
      sh.rotation.x = -Math.PI / 2;
      sh.position.x = side * (totalWidth / 2 - preset.shoulderWidth / 2);
      this.world.add(sh);
      this.decorObjects.push(sh);
    });
  }

  _buildRoadMarkings(preset, L) {
    const { laneWidth, lanesPerSide, shoulderWidth } = preset;
    const lineMatYellow = new THREE.MeshBasicMaterial({ color: 0xffe066 });
    const lineMatWhite = new THREE.MeshBasicMaterial({ color: 0xf5f5f5 });

    // 中央黄线（实线）
    const centerLine = new THREE.Mesh(new THREE.PlaneGeometry(0.25, L), lineMatYellow);
    centerLine.rotation.x = -Math.PI / 2;
    centerLine.position.z = -0.01;
    this.world.add(centerLine);
    this.decorObjects.push(centerLine);

    // 车道分隔（虚线，每 6m 一段，间隔 6m）
    const dashLen = 6, gap = 6, period = dashLen + gap;
    const dashGeom = new THREE.PlaneGeometry(0.2, dashLen);

    const laneYPositions = [];
    for (let s = 0; s < 2; s++) {
      const sign = s === 0 ? 1 : -1;
      for (let l = 0; l < lanesPerSide; l++) {
        const y = sign * (shoulderWidth + l * laneWidth);
        laneYPositions.push(y);
      }
    }

    const dashCount = Math.floor(L / period);
    for (let yi = 0; yi < laneYPositions.length; yi++) {
      const y = laneYPositions[yi];
      for (let d = 0; d < dashCount; d++) {
        const dash = new THREE.Mesh(dashGeom, lineMatWhite);
        dash.rotation.x = -Math.PI / 2;
        dash.position.set(y, 0.02, -L / 2 + d * period + period / 2);
        this.world.add(dash);
        this.decorObjects.push(dash);
      }
    }
  }

  _buildBarriers(preset, L) {
    const totalWidth = preset.shoulderWidth * 2 + preset.lanesPerSide * 2 * preset.laneWidth;
    const h = 1.0;
    const bMat = new THREE.MeshStandardMaterial({ color: 0x2e8b57, roughness: 0.7 });

    [-1, 1].forEach(side => {
      const g = new THREE.BoxGeometry(0.3, h, L);
      const m = new THREE.Mesh(g, bMat);
      m.position.set(side * (totalWidth / 2 + 0.3), h / 2, 0);
      m.castShadow = true;
      m.receiveShadow = true;
      this.world.add(m);
      this.decorObjects.push(m);

      // 立柱（隔 20m 一个）
      const postGeom = new THREE.BoxGeometry(0.15, 0.8, 0.15);
      for (let z = -L / 2; z < L / 2; z += 20) {
        const post = new THREE.Mesh(postGeom, bMat);
        post.position.set(side * (totalWidth / 2 + 0.3), 0.4, z);
        this.world.add(post);
        this.decorObjects.push(post);
      }
    });
  }

  /** 主车 */
  _buildEgo() {
    const car = this._buildCar(0x1565c0, false, true);
    this.world.add(car);
    this.egoCar = car;
    car.userData.isEgo = true;
  }

  /** 构建简化车辆（box 组合） */
  _buildCar(color, isTruck = false, isEgo = false) {
    const group = new THREE.Group();

    if (isTruck) {
      const cabMat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.4 });
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 });

      const cab = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.0, 3.0), cabMat);
      cab.position.set(0, 1.0, 2.2);
      group.add(cab);

      const body = new THREE.Mesh(new THREE.BoxGeometry(2.4, 3.0, 6.0), bodyMat);
      body.position.set(0, 1.5, -1.0);
      group.add(body);

      this._addWheels(group, 2.2, 3.0, [0.75, -0.75], [2.2, 2.2, -2.2, -2.2]);
    } else {
      const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.5 });
      const glassMat = new THREE.MeshStandardMaterial({ color: 0x1a1a2e, roughness: 0.1, metalness: 0.7, transparent: true, opacity: 0.7 });

      const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 4.5), bodyMat);
      body.position.set(0, 0.8, 0);
      body.castShadow = true;
      group.add(body);

      const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.7, 2.2), glassMat);
      top.position.set(0, 1.55, 0.1);
      top.castShadow = true;
      group.add(top);

      // 车灯（主车特殊显示）
      if (isEgo) {
        const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffcc, emissiveIntensity: 1.2 });
        const tailMat = new THREE.MeshStandardMaterial({ color: 0xff3333, emissive: 0xff3333, emissiveIntensity: 0.8 });
        const hL = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.1), headMat);
        hL.position.set(-0.6, 0.85, 2.25);
        const hR = hL.clone(); hR.position.x = 0.6;
        const tL = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.1), tailMat);
        tL.position.set(-0.6, 0.85, -2.25);
        const tR = tL.clone(); tR.position.x = 0.6;
        group.add(hL, hR, tL, tR);
      }

      this._addWheels(group, 1.8, 4.5, [0.75, -0.75], [1.5, -1.5, 1.5, -1.5]);
    }

    // 简化坐标系：车头朝向 +Z
    return group;
  }

  _addWheels(group, w, l, xs, zs) {
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.9 });
    const g = new THREE.CylinderGeometry(0.45, 0.45, 0.28, 16);
    for (let i = 0; i < 4; i++) {
      const wl = new THREE.Mesh(g, wheelMat);
      wl.rotation.z = Math.PI / 2;
      wl.position.set(xs[i % 2], 0.45, zs[i] * (l / 3));
      wl.castShadow = true;
      group.add(wl);
    }
  }

  /** 交通车辆 */
  _buildTraffic() {
    const { preset, traffic } = this.scenario;
    const laneOffset = preset.shoulderWidth;
    const laneCenterX = (side, lane) => (side === 0 ? 1 : -1) * (laneOffset + lane * preset.laneWidth + preset.laneWidth / 2);

    traffic.forEach(v => {
      const car = this._buildCar(v.color, v.isTruck, false);
      car.position.set(laneCenterX(v.side, v.lane), 0, -v.x + preset.roadLength / 2);
      // 反向车道车辆旋转 180°
      if (v.side === 1) car.rotation.y = Math.PI;
      car.userData = { vehicleId: v.id, side: v.side, lane: v.lane, speedKmh: v.vx, x: v.x, y: car.position.x };
      this.world.add(car);
      this.trafficObjects.push(car);
    });
  }

  /** 特殊事件对象 */
  _buildEventObjects() {
    const { specialEvent, preset } = this.scenario;
    if (!specialEvent) return;
    const z = -specialEvent.triggerX + preset.roadLength / 2;

    if (specialEvent.type === 'obstacle') {
      const obs = new THREE.Mesh(
        new THREE.BoxGeometry(specialEvent.obsSize, 0.6, specialEvent.obsSize),
        new THREE.MeshStandardMaterial({ color: 0xff9800, roughness: 0.6 })
      );
      obs.position.set(specialEvent.triggerY, 0.3, z);
      obs.castShadow = true;
      this.world.add(obs);
      this.eventObjects.push(obs);
    } else if (specialEvent.type === 'construction') {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffd93d, emissive: 0xffaa00, emissiveIntensity: 0.3 });
      const count = Math.floor(specialEvent.length / 2);
      for (let i = 0; i < count; i++) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.8, 8), mat);
        cone.position.set(specialEvent.triggerY, 0.4, z + i * 2);
        this.world.add(cone);
        this.eventObjects.push(cone);
      }
    }
  }

  /** 环境装饰：树木、路牌等 */
  _buildEnvironment() {
    const { preset } = this.scenario;
    const L = preset.roadLength;
    const totalWidth = preset.shoulderWidth * 2 + preset.lanesPerSide * 2 * preset.laneWidth;

    // 简化树（cone + cylinder）
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4423 });
    const leavesMat = new THREE.MeshStandardMaterial({ color: 0x2d5a27 });
    const trunkG = new THREE.CylinderGeometry(0.2, 0.3, 2, 8);
    const leavesG = new THREE.ConeGeometry(1.5, 3, 10);

    // 按种子在道路两侧散布树木
    for (let z = -L / 2; z < L / 2; z += 18 + Math.random() * 12) {
      const sideX = (totalWidth / 2) + 5 + Math.random() * 30;
      [-sideX, sideX].forEach(x => {
        const trunk = new THREE.Mesh(trunkG, trunkMat);
        trunk.position.set(x, 1, z); trunk.castShadow = true;
        const leaves = new THREE.Mesh(leavesG, leavesMat);
        leaves.position.set(x, 3.5, z); leaves.castShadow = true;
        this.world.add(trunk); this.world.add(leaves);
        this.decorObjects.push(trunk, leaves);
      });
    }
  }

  /** 设置主车位置 */
  setEgoPose(x, y, heading = 0) {
    if (!this.egoCar) return;
    const { preset } = this.scenario;
    const posX = y;   // 车道方向 → 世界 X（简化）
    const posZ = -x + preset.roadLength / 2;
    this.egoCar.position.set(posX, 0, posZ);
    this.egoCar.rotation.y = -heading;
    this.egoState.x = x; this.egoState.y = y; this.egoState.heading = heading;
  }

  /** 更新交通车辆 */
  updateTraffic(dtSim) {
    if (!this.scenario) return;
    const { preset } = this.scenario;
    this.trafficObjects.forEach(obj => {
      const u = obj.userData;
      // 简化：按各自速度前进（世界坐标 Z 减小方向）
      u.x += (u.speedKmh / 3.6) * dtSim;
      obj.position.z = -u.x + preset.roadLength / 2;
    });
  }

  /** 更新事件状态 */
  updateEvents(dtSim, egoX) {
    // 目前只更新障碍物旋转（轻微摆动提示注意）
    this.eventObjects.forEach(o => { o.rotation.y += dtSim * 0.5; });
  }

  /** 切换视角 */
  switchView() {
    this.viewIndex = (this.viewIndex + 1) % this.viewModes.length;
    return this.viewModes[this.viewIndex];
  }

  /** 更新相机 */
  updateCamera() {
    if (!this.egoCar) return;
    const t = this.egoCar.position;
    const r = this.egoCar.rotation;

    let camPos, lookAt;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(r);
    const up = new THREE.Vector3(0, 1, 0);

    switch (this.viewIndex) {
      case 0: // 第三人称
        camPos = t.clone().add(fwd.clone().multiplyScalar(-8)).add(up.clone().multiplyScalar(3.5));
        lookAt = t.clone().add(fwd.clone().multiplyScalar(4));
        break;
      case 1: // 引擎盖
        camPos = t.clone().add(fwd.clone().multiplyScalar(1.2)).add(up.clone().multiplyScalar(1.4));
        lookAt = t.clone().add(fwd.clone().multiplyScalar(20));
        break;
      case 2: // 俯视
        camPos = t.clone().add(up.clone().multiplyScalar(40));
        lookAt = t.clone();
        break;
      case 3: // 跟车
      default:
        camPos = t.clone().add(fwd.clone().multiplyScalar(-5)).add(up.clone().multiplyScalar(1.8));
        lookAt = t.clone().add(fwd.clone().multiplyScalar(8));
        break;
    }
    this.camera.position.lerp(camPos, 0.15);
    const tgt = new THREE.Vector3().copy(lookAt);
    this.camera.lookAt(tgt);
  }

  /** 渲染一帧 */
  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
