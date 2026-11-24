<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{ heading: number; interactive: boolean }>()
const emit = defineEmits<{ turn: [heading: number, animate: boolean] }>()
const bearing = (angle: number) => ((angle % 360) + 360) % 360
const angleText = computed(() => bearing(Math.round(props.heading)) + '°')
const ticks = Array.from({ length: 72 }, (_, index) => index * 5)
const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map((label, index) => {
  const angle = index * Math.PI / 4
  return { label, degrees: index * 45, x: 50 + 35 * Math.sin(angle), y: 50 - 35 * Math.cos(angle) }
})

const dragging = ref(false)
let gesture: { id: number; x: number; y: number; angle: number; heading: number } | undefined

function pointerAngle(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = event.clientX - box.left - box.width / 2
  const y = event.clientY - box.top - box.height / 2
  return Math.hypot(x, y) < 10 ? undefined : Math.atan2(x, -y) * 180 / Math.PI
}

function begin(event: PointerEvent) {
  if (!props.interactive || event.button !== 0) return
  const angle = pointerAngle(event)
  if (angle === undefined) return
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, angle, heading: props.heading }
}

function move(event: PointerEvent) {
  if (!gesture || gesture.id !== event.pointerId) return
  if (!dragging.value && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 4) return
  const angle = pointerAngle(event)
  if (angle === undefined) return
  if (!dragging.value) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  dragging.value = true
  emit('turn', bearing(gesture.heading + angle - gesture.angle), false)
}

function end() {
  gesture = undefined
  dragging.value = false
}

function select(degrees: number) {
  if (props.interactive) emit('turn', bearing(degrees), true)
}
</script>

<template>
  <div class="heading-compass" :class="{ 'is-interactive': interactive, 'is-dragging': dragging }" role="group"
    aria-label="指北针" :tabindex="interactive ? 0 : undefined"
    @pointerdown="begin" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end"
    @pointerleave="!dragging && end()"
    @keydown.left.prevent="select(heading - 15)" @keydown.right.prevent="select(heading + 15)" @keydown.home.prevent="select(0)">
    <svg class="heading-compass__dial" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="48" class="compass-rim" />
      <circle cx="50" cy="50" r="22" class="compass-inner" />
      <line v-for="degrees in ticks" :key="degrees" x1="50" y1="4" x2="50" :y2="degrees % 15 === 0 ? 9 : 6"
        :transform="'rotate(' + degrees + ' 50 50)'" :class="{ 'is-north': degrees === 0 }" />
      <g :transform="'rotate(' + heading + ' 50 50)'">
        <path class="compass-tip" d="M50 30 44 51 50 48 56 51Z" />
        <path class="compass-tail" d="M50 70 44 51 50 54 56 51Z" />
      </g>
      <circle cx="50" cy="50" r="2.5" class="compass-pin" />
    </svg>
    <template v-for="direction in directions" :key="direction.degrees">
      <button v-if="interactive" type="button" class="heading-compass__direction" :class="{ 'is-north': direction.degrees === 0 }"
        :style="{ left: direction.x + '%', top: direction.y + '%' }" :aria-label="direction.label + ' ' + direction.degrees + '°'"
        @click="select(direction.degrees)">{{ direction.label }}</button>
      <span v-else class="heading-compass__direction" :class="{ 'is-north': direction.degrees === 0 }"
        :style="{ left: direction.x + '%', top: direction.y + '%' }">{{ direction.label }}</span>
    </template>
    <output class="heading-compass__angle" aria-label="当前方位">{{ angleText }}</output>
  </div>
</template>

<style scoped>
.heading-compass {
  position: relative;
  width: 106px;
  height: 106px;
  color: #344553;
  user-select: none;
  touch-action: none;
}
.is-interactive { cursor: grab; }
.is-dragging, .is-dragging button { cursor: grabbing; }
.heading-compass__dial {
  display: block;
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 2px 5px #0005);
  pointer-events: none;
}
.compass-rim { fill: #f4f7f8; stroke: #c6cfd5; }
.compass-inner { fill: #fff; stroke: #d1d8dd; }
.heading-compass__dial line { stroke: #87949e; stroke-width: .85; }
.heading-compass__dial line.is-north { stroke: #d12b38; stroke-width: 2; }
.compass-tip { fill: #dc3644; }
.compass-tail { fill: #92a0aa; }
.compass-pin { fill: #415461; stroke: #fff; }
.heading-compass__direction {
  position: absolute;
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  min-width: 18px;
  height: 17px;
  padding: 0 2px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: 700 8px/1 var(--font-mono);
}
.heading-compass__direction.is-north { color: #ae1425; font-size: 10px; }
button.heading-compass__direction { cursor: pointer; }
button.heading-compass__direction:hover, button.heading-compass__direction:focus-visible { background: #dce6ed; }
.heading-compass__angle {
  position: absolute;
  top: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%);
  padding: 3px 7px;
  border-radius: 4px;
  background: #101820;
  color: #edf5fa;
  font: 12px var(--font-mono);
  opacity: 0;
  pointer-events: none;
}
.heading-compass:hover .heading-compass__angle, .heading-compass:focus-within .heading-compass__angle { opacity: 1; }
</style>
