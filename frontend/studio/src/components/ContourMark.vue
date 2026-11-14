<template>
  <svg class="contour" viewBox="0 0 320 260" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id="peakGlow" cx="50%" cy="52%" r="50%">
        <stop offset="0%" stop-color="#f2a33c" stop-opacity="0.22" />
        <stop offset="100%" stop-color="#f2a33c" stop-opacity="0" />
      </radialGradient>
    </defs>
    <circle cx="158" cy="136" r="118" fill="url(#peakGlow)" />
    <g stroke="currentColor" fill="none" stroke-width="1">
      <path d="M160 32C200 36 236 58 244 92c8 34-12 66-44 80-32 14-72 12-100-6C72 148 60 116 68 88 76 60 116 28 160 32Z" opacity=".5" />
      <path d="M160 52c32 4 60 22 66 48 6 28-10 52-36 62-26 10-58 8-80-6-22-14-32-38-26-60 6-22 36-48 76-44Z" opacity=".45" />
      <path d="M160 72c24 4 44 18 48 38 4 22-10 40-30 48-20 8-44 6-60-6-16-12-24-30-20-46 4-16 30-38 62-34Z" opacity=".42" />
      <path d="M160 92c16 3 30 13 32 28 2 16-8 28-22 33-14 5-30 3-42-6-12-9-18-22-15-34 3-12 25-24 47-21Z" opacity=".4" />
      <path d="M158 112c10 2 19 9 20 19 1 11-7 19-17 22-10 3-22 0-30-7-8-7-12-17-9-26 3-9 20-10 36-8Z" opacity=".4" />
      <path d="M36 214h248M36 214v-8M284 214v-8M160 214v-6" opacity=".35" />
      <path d="M158 96v-14M158 176v14M108 136H94M222 136h14" opacity=".3" stroke-dasharray="2 4" />
    </g>
    <circle cx="158" cy="136" r="3.2" fill="currentColor" />
    <circle cx="158" cy="136" r="9" stroke="currentColor" opacity=".35" />
    <g font-family="IBM Plex Mono, monospace" font-size="7.5" fill="currentColor" opacity=".55" letter-spacing="1">
      <text x="36" y="230">2360</text>
      <text x="160" y="230" text-anchor="middle">2520</text>
      <text x="284" y="230" text-anchor="end">2680 m</text>
      <text x="38" y="42">N 38°25′</text>
      <text x="282" y="42" text-anchor="end">E 100°21′</text>
    </g>
  </svg>
</template>

<style scoped>
.contour {
  width: 100%;
  height: auto;
  color: rgba(242, 163, 60, 0.55);
}
</style>
