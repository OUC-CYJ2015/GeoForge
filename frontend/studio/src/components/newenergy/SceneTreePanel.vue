﻿<script setup lang="ts">
import { computed, reactive } from 'vue'
import type { EnergyZone, EnergyZoneKind } from '@/types'
import type { ParkBuilding } from '@/lib/newenergy/park'
import { ZONE_KIND_META } from '@/lib/newenergy/engine'

type SceneNodeKey =
  | 'imagery'
  | 'buildings'
  | 'contours'
  | 'terrainShadows'
  | 'marker'
  | 'zones'
  | 'pv'
  | 'storage'
  | 'charger'
  | 'shadows'

interface SceneTreeState {
  imagery: boolean
  buildings: boolean
  contours: boolean
  terrainShadows: boolean
  marker: boolean
  zones: boolean
  pv: boolean
  storage: boolean
  charger: boolean
  shadows: boolean
}

const props = defineProps<{
  zones: EnergyZone[]
  buildings: ParkBuilding[]
  counts: { buildings: number; pv: number; storage: number; charger: number }
  state: SceneTreeState
  imageryStatus: 'idle' | 'loading' | 'ready' | 'failed'
  imageryZoom?: number
  imageryDetail?: string
  imageryProgress: number
}>()

const emit = defineEmits<{
  toggle: [key: SceneNodeKey]
  toggleZone: [zoneId: string]
  focus: [zoneId: string]
  focusBuilding: [buildingId: string]
  reloadImagery: []
}>()

const expanded = reactive({ base: true, buildings: true, energy: true, zones: true })

const imageryLabel = computed(() => {
  switch (props.imageryStatus) {
    case 'loading':
      return `加载 ${props.imageryProgress}%`
    case 'ready':
      return props.imageryDetail ?? (props.imageryZoom === undefined ? '0.5 m/px' : `Z${props.imageryZoom}`)
    case 'failed':
      return '不可用'
    default:
      return '未加载'
  }
})

const enabledZoneCount = computed(() => props.zones.filter((z) => z.enabled && z.suitable).length)
const layerCount = computed(() => Object.values(props.state).filter(Boolean).length)

const KIND_TONE: Record<EnergyZoneKind, string> = {
  roof: ZONE_KIND_META.roof.tone,
  ground: ZONE_KIND_META.ground.tone,
  carport: ZONE_KIND_META.carport.tone,
  parking: ZONE_KIND_META.parking.tone,
}
</script>

<template>
  <div class="tree">
    <div class="tree__head">
      <span class="mono">场景树</span>
      <span class="tree__meta mono">{{ layerCount }} 个图层</span>
    </div>

    <div class="tree__body">
      <!-- 底图与地形 -->
      <div class="group">
        <button class="group__head" type="button" @click="expanded.base = !expanded.base">
          <span class="caret" :class="{ 'is-open': expanded.base }" />
          <span class="group__label">底图与地形</span>
          <span class="group__meta mono">{{ imageryStatus === 'ready' ? '影像在线' : '演示地形' }}</span>
        </button>
        <div v-show="expanded.base" class="group__children">
          <div class="node" :class="{ 'is-off': !state.imagery }">
            <button class="node__eye" type="button" :title="state.imagery ? '隐藏卫星底图' : '显示卫星底图'" @click="emit('toggle', 'imagery')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.imagery" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'imagery')">
              <span class="node__dot" :class="`is-${imageryStatus}`" />
              <span class="node__label">实际卫星底图</span>
              <span class="node__meta mono">{{ imageryLabel }}</span>
            </button>
            <button
              v-if="imageryStatus === 'failed' || imageryStatus === 'idle'"
              class="node__action mono"
              type="button"
              @click="emit('reloadImagery')"
            >
              加载
            </button>
          </div>

          <div class="node node--parent" :class="{ 'is-off': !state.buildings }">
            <button class="node__caret" type="button" @click="expanded.buildings = !expanded.buildings">
              <span class="caret" :class="{ 'is-open': expanded.buildings }" />
            </button>
            <button class="node__eye" type="button" @click="emit('toggle', 'buildings')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.buildings" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'buildings')">
              <span class="node__label">园区建筑物</span>
              <span class="node__meta mono">{{ counts.buildings }} 栋</span>
            </button>
          </div>

          <div v-show="expanded.buildings && state.buildings" class="zones">
            <button
              v-for="building in buildings"
              :key="building.id"
              class="zone-row"
              type="button"
              :title="`定位到 ${building.name}`"
              @click="emit('focusBuilding', building.id)"
            >
              <span class="zone-row__dot" style="background: #9aa6b2" />
              <span class="zone-row__name">{{ building.name }}</span>
              <span class="zone-row__meta mono">{{ building.heightM }} m</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.contours }">
            <button class="node__eye" type="button" @click="emit('toggle', 'contours')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.contours" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'contours')">
              <span class="node__label">地形等高线</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.terrainShadows }">
            <button class="node__eye" type="button" @click="emit('toggle', 'terrainShadows')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.terrainShadows" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'terrainShadows')">
              <span class="node__label">地形自阴影</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.marker }">
            <button class="node__eye" type="button" @click="emit('toggle', 'marker')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.marker" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'marker')">
              <span class="node__label">场址标记</span>
            </button>
          </div>
        </div>
      </div>

      <!-- 新能源设施 -->
      <div class="group">
        <button class="group__head" type="button" @click="expanded.energy = !expanded.energy">
          <span class="caret" :class="{ 'is-open': expanded.energy }" />
          <span class="group__label">新能源设施</span>
          <span class="group__meta mono">光储充</span>
        </button>
        <div v-show="expanded.energy" class="group__children">
          <div class="node node--parent" :class="{ 'is-off': !state.zones }">
            <button class="node__caret" type="button" @click="expanded.zones = !expanded.zones">
              <span class="caret" :class="{ 'is-open': expanded.zones }" />
            </button>
            <button class="node__eye" type="button" @click="emit('toggle', 'zones')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.zones" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'zones')">
              <span class="node__label">候选布置区域</span>
              <span class="node__meta mono">{{ enabledZoneCount }}/{{ zones.length }}</span>
            </button>
          </div>

          <div v-show="expanded.zones && state.zones" class="zones">
            <button
              v-for="zone in zones"
              :key="zone.id"
              class="zone-row"
              type="button"
              :class="{ 'is-off': !zone.enabled || !zone.suitable }"
              :title="zone.excludedReason ?? '点击定位到该区域'"
              @click="emit('focus', zone.id)"
            >
              <span class="zone-row__dot" :style="{ background: KIND_TONE[zone.kind] }" />
              <span class="zone-row__name">{{ zone.name }}</span>
              <span class="zone-row__meta mono">{{ zone.score }}</span>
              <span class="zone-row__switch" :class="{ 'is-on': zone.enabled }" @click.stop="emit('toggleZone', zone.id)" />
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.pv }">
            <button class="node__eye" type="button" @click="emit('toggle', 'pv')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.pv" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'pv')">
              <span class="node__label">光伏阵列</span>
              <span class="node__meta mono">{{ counts.pv }}</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.storage }">
            <button class="node__eye" type="button" @click="emit('toggle', 'storage')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.storage" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'storage')">
              <span class="node__label">储能电池柜</span>
              <span class="node__meta mono">{{ counts.storage }}</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.charger }">
            <button class="node__eye" type="button" @click="emit('toggle', 'charger')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.charger" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'charger')">
              <span class="node__label">充电桩</span>
              <span class="node__meta mono">{{ counts.charger }}</span>
            </button>
          </div>

          <div class="node" :class="{ 'is-off': !state.shadows }">
            <button class="node__eye" type="button" @click="emit('toggle', 'shadows')">
              <svg class="eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.6" /><path v-if="!state.shadows" class="eye__slash" d="M4 20 20 4" /></svg>
            </button>
            <button class="node__body" type="button" @click="emit('toggle', 'shadows')">
              <span class="node__label">日照投影</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tree {
  padding: 10px 10px 6px;
  border-bottom: 1px solid var(--line);
}
.tree__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--accent);
}
.tree__meta {
  font-size: 9px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}
.tree__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.group__head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 4px;
  border: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 11px;
  cursor: pointer;
}
.group__head:hover {
  color: var(--text);
}
.group__label {
  flex: 1;
  text-align: left;
  letter-spacing: 0.04em;
}
.group__meta {
  font-size: 8.5px;
  color: var(--muted-2);
}
.group__children {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 1px 0 4px 7px;
  padding-left: 6px;
  border-left: 1px solid rgba(148, 178, 208, 0.14);
}
.caret {
  width: 0;
  height: 0;
  border-left: 4px solid currentColor;
  border-top: 3.5px solid transparent;
  border-bottom: 3.5px solid transparent;
  opacity: 0.65;
  transition: transform 0.15s ease;
}
.caret.is-open {
  transform: rotate(90deg);
}
.node {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 2px;
  padding: 0 2px;
}
.node:hover {
  background: rgba(255, 255, 255, 0.035);
}
.node.is-off .node__label {
  color: var(--muted-2);
}
.node__eye,
.node__caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.node__caret {
  width: 12px;
}
.node__eye:hover {
  color: var(--accent);
}
.eye {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
}
.eye__slash {
  stroke-width: 2;
}
.node__body {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 2px;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
}
.node__label {
  flex: 1;
  font-size: 10.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.node__meta {
  font-size: 8.5px;
  color: var(--muted-2);
}
.node__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted-2);
  flex: none;
}
.node__dot.is-ready {
  background: #86efac;
  box-shadow: 0 0 6px rgba(134, 239, 172, 0.6);
}
.node__dot.is-loading {
  background: var(--accent);
  animation: treePulse 1s infinite;
}
.node__dot.is-failed {
  background: #f87171;
}
@keyframes treePulse {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 1; }
}
.node__action {
  padding: 1px 5px;
  border: 1px solid rgba(242, 163, 60, 0.4);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.08);
  color: var(--accent);
  font-size: 8.5px;
  cursor: pointer;
}
.zones {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 2px 0 3px 14px;
}
.zone-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 3px 4px;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: inherit;
  font-size: 10px;
  text-align: left;
  cursor: pointer;
}
.zone-row:hover {
  background: rgba(242, 163, 60, 0.08);
}
.zone-row.is-off {
  opacity: 0.42;
}
.zone-row__dot {
  width: 6px;
  height: 6px;
  border-radius: 1px;
  flex: none;
}
.zone-row__name {
  flex: 1;
  min-width: 0;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.zone-row__meta {
  font-size: 8.5px;
  color: var(--muted-2);
}
.zone-row__switch {
  position: relative;
  width: 18px;
  height: 10px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.12);
  flex: none;
  transition: background 0.16s;
}
.zone-row__switch::after {
  content: '';
  position: absolute;
  top: 1px;
  left: 1px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted);
  transition: transform 0.16s, background 0.16s;
}
.zone-row__switch.is-on {
  background: rgba(242, 163, 60, 0.35);
}
.zone-row__switch.is-on::after {
  transform: translateX(8px);
  background: var(--accent);
}
</style>
