<script setup lang="ts">
import type { TerrainParams } from '@/types'

const demLevel = defineModel<number>('demLevel', { required: true })
const imageLevel = defineModel<number>('imageLevel', { required: true })
const includeImagery = defineModel<boolean>('includeImagery', { required: true })
const mapSource = defineModel<TerrainParams['mapSource']>('mapSource', { required: true })
const threads = defineModel<number>('threads', { required: true })
</script>

<template>
  <div class="download-fields">
    <label class="field">
      <span class="field__label">地形层级</span>
      <select v-model.number="demLevel" class="input">
        <option v-for="z in [9, 10, 11, 12, 13, 14, 15]" :key="z" :value="z">Z{{ z }}</option>
      </select>
    </label>
    <label class="field">
      <span class="field__label">下载线程</span>
      <select v-model.number="threads" class="input">
        <option v-for="t in [2, 4, 8, 16]" :key="t" :value="t">{{ t }} 线程</option>
      </select>
    </label>
    <label class="download-fields__toggle">
      <input v-model="includeImagery" type="checkbox" />
      同时下载影像
    </label>
    <label class="field">
      <span class="field__label">影像级别</span>
      <select v-model.number="imageLevel" class="input" :disabled="!includeImagery">
        <option v-for="z in [13, 14, 15, 16, 17, 18, 19]" :key="z" :value="z">Z{{ z }}</option>
      </select>
    </label>
    <label class="field">
      <span class="field__label">影像数据源</span>
      <select v-model="mapSource" class="input" :disabled="!includeImagery">
        <option v-if="mapSource === undefined" :value="undefined">服务端默认</option>
        <option value="ArcGIS">ArcGIS World Imagery</option>
        <option value="OSM">OpenStreetMap</option>
        <option value="Tianditu">天地图（需服务端令牌）</option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.download-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.download-fields__toggle {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
</style>
