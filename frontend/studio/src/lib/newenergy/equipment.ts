import type { EnergyFacility, EnergyFacilityModel, EnergyZoneKind } from '@/types'

export const PV_WIDTH_M = 2.278
export const PV_DEPTH_M = 1.134

export function equipmentModel(
  facility: Pick<EnergyFacility, 'kind' | 'model' | 'panelWidthM' | 'panelDepthM'>,
  zoneKind?: EnergyZoneKind,
): EnergyFacilityModel {
  if (facility.model) return facility.model
  switch (facility.kind) {
    case 'pv':
      return {
        code: 'PV-GENERIC',
        widthM: facility.panelWidthM ?? PV_WIDTH_M,
        depthM: facility.panelDepthM ?? PV_DEPTH_M,
        heightM: 0.07,
        mounting: zoneKind === 'roof' ? 'roof' : zoneKind === 'carport' ? 'canopy' : 'ground',
      }
    case 'storage':
      return { code: 'ESS-GENERIC', widthM: 1.8, depthM: 1.2, heightM: 2.2 }
    case 'charger':
      return { code: 'EVSE-DC-GENERIC', widthM: 0.55, depthM: 0.45, heightM: 1.9, connectorCount: 2 }
  }
}
