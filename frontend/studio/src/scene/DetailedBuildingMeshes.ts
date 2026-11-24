import * as THREE from 'three'
import { edges, fits, parapetOutline, projectToEdge, distance, roofGeometry, type DetailedBuilding, type PlanPoint } from '@/lib/newenergy/buildingDetail'

export function detailedMeshes(building: DetailedBuilding, group: THREE.Group, retain: Array<{ dispose(): void }>) {
  const roof = roofGeometry(building)
  const materials = {
    roof: new THREE.MeshLambertMaterial({ color: 0xaab4bd, side: THREE.DoubleSide }),
    wall: new THREE.MeshLambertMaterial({ color: 0xdbe3ea, side: THREE.DoubleSide }),
    windows: new THREE.MeshLambertMaterial({ color: 0x6e8b9f, side: THREE.DoubleSide }),
    glass: new THREE.MeshLambertMaterial({ color: 0x48728e, side: THREE.DoubleSide }),
    vent: new THREE.MeshLambertMaterial({ color: 0x8595a1, side: THREE.DoubleSide }),
    obstacle: new THREE.MeshLambertMaterial({ color: 0xad8265, side: THREE.DoubleSide }),
  }
  retain.push(...Object.values(materials))
  const batches = new Map<THREE.Material, number[]>()
  const mesh = (positions: number[], material: THREE.Material) => {
    const batch = batches.get(material) ?? []
    for (const value of positions) batch.push(value)
    batches.set(material,batch)
  }
  const buildMesh = (positions: number[], material: THREE.Material) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions,3))
    geometry.computeVertexNormals()
    retain.push(geometry)
    const result = new THREE.Mesh(geometry,material)
    result.userData.buildingId = building.id
    group.add(result)
  }
  const position = (p: PlanPoint,y: number) => [p.x, y + building.baseY, p.z]
  const cap = (polygon: PlanPoint[], height: (p: PlanPoint) => number, material: THREE.Material) => {
    const triangles = THREE.ShapeUtils.triangulateShape(polygon.map(p => new THREE.Vector2(p.x,p.z)),[])
    return mesh(triangles.flatMap(triangle => [...triangle].reverse().flatMap(i => position(polygon[i],height(polygon[i])))), material)
  }
  const strip = (a: PlanPoint,b: PlanPoint,lowA: number,lowB: number,highA: number,highB: number,material: THREE.Material) => {
    if (Math.abs(highA-lowA)+Math.abs(highB-lowB) < 1e-6) return
    const v = [position(a,lowA),position(b,lowB),position(b,highB),position(a,highA)]
    mesh([0,1,2,0,2,3].flatMap(i=>v[i]),material)
  }
  const prism = (polygon: PlanPoint[], height: (p: PlanPoint) => number, lift: number, material: THREE.Material) => {
    cap(polygon,p=>height(p)+lift,material)
    for (const [a,b] of edges(polygon)) strip(a,b,height(a),height(b),height(a)+lift,height(b)+lift,material)
  }
  const eaves = building.floorHeight*building.floors
  const walls = edges(building.footprint)
  for (const [[a,b],i] of walls.map((edge,i)=>[edge,i] as const)) {
    const style = building.facades[i] ?? 'windows'
    for (let floor=0; floor<building.floors; floor++) {
      const low = floor*building.floorHeight, high = low+building.floorHeight
      if (style === 'wall') strip(a,b,low,low,high,high,materials.wall)
      else {
        const sill = low+building.floorHeight*(style === 'glass' ? 0.08 : 0.34)
        const head = high-building.floorHeight*(style === 'glass' ? 0.08 : 0.32)
        strip(a,b,low,low,sill,sill,materials.wall)
        strip(a,b,sill,sill,head,head,materials[style])
        strip(a,b,head,head,high,high,materials.wall)
      }
    }
  }
  for (const face of roof.faces) {
    cap(face.points,face.height,materials.roof)
    for (const [a,b] of edges(face.points)) {
      const edge = walls.find(([p,q])=>distance(a,projectToEdge(a,p,q))<0.002 && distance(b,projectToEdge(b,p,q))<0.002)
      if (edge) strip(a,b,eaves,eaves,face.height(a),face.height(b),materials.wall)
    }
  }
  for (const wall of building.parapets) {
    const outline = parapetOutline(building,wall)
    if (!outline.length) continue
    for (const face of roof.faces) for (const [a,b] of edges(face.points)) {
      const [start,end] = walls[wall.edge]
      if ([a,b].some(p=>distance(p,projectToEdge(p,start,end))>=0.002)) continue
      const dx = outline[3].x-start.x, dz = outline[3].z-start.z
      prism([a,b,{x:b.x+dx,z:b.z+dz},{x:a.x+dx,z:a.z+dz}],face.height,wall.height,materials.roof)
    }
  }
  for (const object of building.objects) {
    const face = roof.faces.find(f=>fits(f.points,object.points))
    if (face) prism(object.points, face.height, object.height, materials[object.kind])
  }
  for (const [material, positions] of batches) buildMesh(positions,material)
}
