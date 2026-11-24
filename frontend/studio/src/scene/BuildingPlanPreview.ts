import * as THREE from 'three'
import { edges, parapetOutline, pointKey, roofGeometry, type DetailedBuilding, type PlanPoint } from '@/lib/newenergy/buildingDetail'
import type { TerrainScene } from './TerrainScene'

export class BuildingPlanPreview {
  private readonly group = new THREE.Group()
  constructor(private readonly scene: TerrainScene) {
    scene.scene.add(this.group)
  }

  update(building: DetailedBuilding, pending: PlanPoint[], edgeIndex: number, level: string, panels: Array<{ outline: PlanPoint[]; invalid: boolean; selected: boolean }>) {
    this.clear()
    const roof = roofGeometry(building)
    const ground = (p: PlanPoint) => this.scene.sampleGroundHeightLocal(p.x,p.z)
    const point = (p: PlanPoint) => new THREE.Vector3(p.x,Math.max(ground(p),building.baseY)+1,p.z)
    const stroke = (points: PlanPoint[], color: number, close = false) => {
      if (points.length < 2) return
      const geometry = new THREE.BufferGeometry().setFromPoints((close ? [...points,points[0]] : points).map(point))
      const material = new THREE.LineBasicMaterial({ color, depthTest:false, depthWrite:false })
      const line = new THREE.Line(geometry,material)
      line.renderOrder = 40
      this.group.add(line)
    }
    const mark = (points: PlanPoint[], color: number, size: number) => {
      const geometry = new THREE.BufferGeometry().setFromPoints(points.map(point))
      const material = new THREE.PointsMaterial({ color,size,sizeAttenuation:false,depthTest:false,depthWrite:false })
      const dots = new THREE.Points(geometry,material)
      dots.renderOrder = 41
      this.group.add(dots)
    }
    for (const face of roof.faces) {
      const polygon = face.points
      const triangles = THREE.ShapeUtils.triangulateShape(polygon.map(p=>new THREE.Vector2(p.x,p.z)),[])
      const geometry = new THREE.BufferGeometry().setFromPoints(triangles.flatMap(t=>t.map(i=>point(polygon[i]))))
      const fill = new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({
        color: 0x42bda3, transparent:true, opacity:0.14, depthTest:false, depthWrite:false, side:THREE.DoubleSide,
      }))
      fill.renderOrder = 39
      this.group.add(fill)
    }
    stroke(building.footprint,0x50e8be,true)
    if (edges(building.footprint)[edgeIndex]) stroke([...edges(building.footprint)[edgeIndex]],0xffffff)
    for (const line of building.lines) stroke([line.a,line.b],roof.error ? 0xff695c : line.kind === 'ridge' ? 0xffba62 : 0x7dcbff)
    for (const wall of building.parapets) stroke(parapetOutline(building,wall),0xe0e7ed,true)
    for (const [color, subset] of [
      [0x7cb8ee, panels.filter(p => !p.invalid && !p.selected)],
      [0xff8263, panels.filter(p => p.invalid && !p.selected)],
      [0xffe296, panels.filter(p => p.selected)],
    ] as const) {
      if (!subset.length) continue
      const positions = subset.flatMap(panel => edges(panel.outline).flatMap(edge => edge.map(point)))
      const geometry = new THREE.BufferGeometry().setFromPoints(positions)
      const material = new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false })
      const outlines = new THREE.LineSegments(geometry, material)
      outlines.renderOrder = 41
      this.group.add(outlines)
    }
    stroke(pending,0xffffff)
    mark([...roof.vertices,...pending],0x65f0c9,6)
    mark(roof.vertices.filter(p=>pointKey(p) === level),0xffffff,11)
  }

  dispose() {
    this.clear()
    this.group.removeFromParent()
  }

  private clear() {
    for (const child of this.group.children as Array<THREE.Mesh | THREE.Line | THREE.Points>) {
      child.geometry.dispose()
      ;(child.material as THREE.Material).dispose()
    }
    this.group.clear()
  }
}
