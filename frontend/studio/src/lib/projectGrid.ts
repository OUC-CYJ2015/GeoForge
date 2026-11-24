import { centralMeridian, crsById, projectToMeters, unprojectFromMeters, zoneForLon } from './crs'

const crs = crsById('cgcs2000_gk')

/** Three.js X points along grid east and Z points along grid south. */
export function createProjectGrid([lon0, lat0]: [number, number]) {
  const zone = zoneForLon(lon0, crs)
  const origin = projectToMeters(lon0, lat0, crs, zone)

  return {
    crs,
    zone,
    centralMeridian: centralMeridian(crs, zone),
    origin,
    toLocal(lon: number, lat: number) {
      const { x, y } = projectToMeters(lon, lat, crs, zone)
      return { x: x - origin.x, z: origin.y - y }
    },
    toLonLat(x: number, z: number) {
      if (x === 0 && z === 0) return { lon: lon0, lat: lat0 }
      return unprojectFromMeters(origin.x + x, origin.y - z, crs, zone)
    },
  }
}

export type ProjectGrid = ReturnType<typeof createProjectGrid>
