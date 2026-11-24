<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{ heading: number; interactive: boolean }>()
const emit = defineEmits<{ turn: [heading: number, animate: boolean] }>()
const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
const bearing = (angle: number) => ((angle % 360) + 360) % 360
const angleText = computed(() => bearing(Math.round(props.heading)) + '°')
const ticks = computed(() => {
  const start = Math.floor((props.heading - 105) / 5) * 5
  return Array.from({ length: 44 }, (_, index) => {
    const angle = start + index * 5
    const degrees = bearing(angle)
    return { angle, degrees, left: 50 + (angle - props.heading) / 2, label: degrees % 45 === 0 ? directions[degrees / 45] : '' }
  })
})
const dragging = ref(false)
let gesture: { id: number; x: number; heading: number; width: number } | undefined

function begin(event: PointerEvent) {
  if (!props.interactive || event.button !== 0) return
  gesture = { id: event.pointerId, x: event.clientX, heading: props.heading, width: (event.currentTarget as HTMLElement).clientWidth }
}

function move(event: PointerEvent) {
  if (!gesture || gesture.id !== event.pointerId) return
  const dx = event.clientX - gesture.x
  if (!dragging.value && Math.abs(dx) < 4) return
  if (!dragging.value) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  dragging.value = true
  emit('turn', bearing(gesture.heading - 200 * dx / gesture.width), false)
}

function end() {
  gesture = undefined
  dragging.value = false
}

function select(degrees: number) {
  if (props.interactive) emit('turn', degrees, true)
}
</script>

<template>
  <div class="heading-compass" :class="{ 'is-interactive': interactive, 'is-dragging': dragging }">
    <span class="heading-compass__icon" aria-hidden="true">✧</span>
    <div class="heading-compass__track" role="group" aria-label="相机方位" :tabindex="interactive ? 0 : undefined"
      @pointerdown="begin" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end"
      @pointerleave="!dragging && end()"
      @keydown.left.prevent="select(heading - 15)" @keydown.right.prevent="select(heading + 15)" @keydown.home.prevent="select(0)">
      <div v-for="tick in ticks" :key="tick.angle" class="heading-compass__tick"
        :class="{ 'is-major': tick.degrees % 15 === 0, 'is-north': tick.degrees === 0 }"
        :style="{ left: tick.left + '%' }">
        <button v-if="tick.label && interactive" type="button" :aria-label="tick.label + ' ' + tick.degrees + '°'"
          :tabindex="tick.left > 0 && tick.left < 100 ? 0 : -1" @click="select(tick.degrees)">
          {{ tick.label }}
        </button>
        <span v-else-if="tick.label">{{ tick.label }}</span>
        <small v-if="tick.degrees % 15 === 0">{{ tick.degrees }}°</small>
      </div>
      <span class="heading-compass__index" aria-hidden="true"></span>
    </div>
    <output class="heading-compass__angle" aria-label="当前方位">{{ angleText }}</output>
  </div>
</template>

<style scoped>
.heading-compass {
  position: relative;
  display: flex;
  align-items: center;
  width: min(320px, 100%);
  height: 52px;
  background: #101820;
  border: 1px solid #364554;
  border-radius: 5px;
  color: #edf5fa;
  user-select: none;
}
.heading-compass__icon { flex: none; width: 34px; text-align: center; font-size: 24px; color: #b9cedc; }
.heading-compass__track {
  position: relative;
  flex: 1;
  height: 100%;
  overflow: hidden;
  touch-action: none;
  border-left: 1px solid #364554;
}
.is-interactive .heading-compass__track { cursor: grab; }
.is-dragging .heading-compass__track, .is-dragging button { cursor: grabbing; }
.heading-compass__tick {
  position: absolute;
  top: 34px;
  width: 1px;
  height: 4px;
  background: #688294;
  pointer-events: none;
}
.heading-compass__tick.is-major { height: 8px; }
.heading-compass__tick.is-north { color: #ffcc78; background: currentColor; }
.heading-compass__tick button, .heading-compass__tick span, .heading-compass__tick small {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
}
.heading-compass__tick button, .heading-compass__tick span { bottom: 6px; font: 700 12px var(--font-mono); }
.heading-compass__tick button {
  pointer-events: auto;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.heading-compass__tick button:hover, .heading-compass__tick button:focus-visible { background: #293947; }
.heading-compass__tick small { top: 8px; color: inherit; font: 8px var(--font-mono); }
.heading-compass__index {
  position: absolute;
  left: 50%;
  top: 2px;
  transform: translateX(-50%);
  border: 4px solid transparent;
  border-top-color: #b9e5ff;
  pointer-events: none;
}
.heading-compass__angle {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  padding: 3px 7px;
  background: #101820;
  border-radius: 4px;
  font: 12px var(--font-mono);
  opacity: 0;
  pointer-events: none;
}
.heading-compass:hover .heading-compass__angle, .heading-compass:focus-within .heading-compass__angle { opacity: 1; }
</style>
