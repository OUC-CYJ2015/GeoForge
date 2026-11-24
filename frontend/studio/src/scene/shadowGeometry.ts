import { InstancedMesh, Matrix4, Mesh, Vector3, type Object3D } from 'three'

export function shadowTriangles(roots: readonly Object3D[], terrain: Mesh | null) {
  const values: number[] = []
  const matrix = new Matrix4()
  const instance = new Matrix4()
  const point = new Vector3()
  for (const root of terrain ? [terrain, ...roots] : roots) {
    root.updateWorldMatrix(true, true)
    root.traverse(object => {
      if (!(object instanceof Mesh)) return
      const position = object.geometry.getAttribute('position')
      if (!position) return
      const index = object.geometry.getIndex()
      const count = index?.count ?? position.count
      const instances = object instanceof InstancedMesh ? object.count : 1
      for (let i = 0; i < instances; i++) {
        matrix.copy(object.matrixWorld)
        if (object instanceof InstancedMesh) {
          object.getMatrixAt(i, instance)
          matrix.multiply(instance)
        }
        for (let j = 0; j + 2 < count; j += 3) {
          for (let k = j; k < j + 3; k++) {
            point.fromBufferAttribute(position, index ? index.getX(k) : k)
            if (object !== terrain) point.applyMatrix4(matrix)
            values.push(point.x, point.y, point.z)
          }
        }
      }
    })
  }
  return Float32Array.from(values)
}
