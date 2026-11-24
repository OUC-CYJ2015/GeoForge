import * as THREE from 'three'

/**
 * 地形着色器：
 * - 高程 + 坡度分层的测绘色带，平原草甸 → 灌丛 → 裸岩 → 雪线；
 * - 等高线（计曲线加粗）；
 * - 太阳直射 + 天光环境；
 * - 用大气背景纹理（同屏幕 UV）做远端大气雾，地形与天际线自然衔接；
 * - 可选卫星影像贴图（GeoForge 服务产出的 imagery.jpg）。
 */
export function createTerrainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    // 地形始终双面可见：任意 DEM 编码器的绕序差异都不应产生豁口
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aElev;
      attribute float aShadow;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vElev;
      varying vec2 vScreenUv;
      varying float vShadow;
      uniform float uExaggeration;

      void main() {
        vUv = uv;
        vElev = aElev;
        vShadow = aShadow;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec3 n = normal;
        n.y /= max(uExaggeration, 0.001);
        vNormalW = normalize(mat3(modelMatrix) * n);
        vec4 clip = projectionMatrix * viewMatrix * wp;
        vScreenUv = clip.xy / clip.w * 0.5 + 0.5;
        gl_Position = clip;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform vec3 uAmbient;
      uniform float uDaylight;
      uniform float uFogDensity;
      uniform float uSkyFogGain;
      uniform float uUseSkyFog;
      uniform float uHasImagery;
      uniform float uUnlitImagery;
      uniform float uPlanView;
      uniform float uShowContour;
      uniform float uContourInterval;
      uniform float uMinElev;
      uniform float uMaxElev;
      uniform sampler2D uSkyTex;
      uniform sampler2D uImagery;
      uniform float uOpacity;
      uniform float uShadowOn;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vElev;
      varying vec2 vScreenUv;
      varying float vShadow;

      void main() {
        vec3 N = normalize(vNormalW);
        if (!gl_FrontFacing) N = -N;
        vec3 L = normalize(uSunDir);
        float ndl = dot(N, L);
        float diff = clamp(ndl, 0.0, 1.0);
        float wrap = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);

        float t = clamp((vElev - uMinElev) / max(1.0, uMaxElev - uMinElev), 0.0, 1.0);
        float slope = 1.0 - clamp(N.y, 0.0, 1.0);

        // 干草原 → 灌丛 → 裸岩 → 雪
        vec3 col = mix(vec3(0.31, 0.27, 0.16), vec3(0.15, 0.20, 0.12), smoothstep(0.02, 0.42, t));
        col = mix(col, vec3(0.27, 0.25, 0.22), smoothstep(0.50, 0.82, t));
        col = mix(col, vec3(0.85, 0.86, 0.87), smoothstep(0.87, 0.99, t) * smoothstep(0.62, 0.28, slope));
        col = mix(col, vec3(0.21, 0.20, 0.19), smoothstep(0.34, 0.78, slope));

        if (uHasImagery > 0.5) {
          vec3 imagery = texture2D(uImagery, vUv).rgb;
          if (uUnlitImagery > 0.5 && uPlanView < 0.5) {
            gl_FragColor = vec4(imagery, uOpacity);
            #include <colorspace_fragment>
            return;
          }
          col = uPlanView > 0.5 ? imagery : mix(col, imagery, 0.88);
        }

        // 微纹理：让平面不至于「塑料感」
        float grain = fract(sin(dot(floor(vUv * 900.0), vec2(12.9898, 78.233))) * 43758.5453);
        col *= 0.965 + grain * 0.06;

        if (uShowContour > 0.5) {
          float f = vElev / uContourInterval;
          float w = max(fwidth(f), 1e-5);
          float line = abs(fract(f + 0.5) - 0.5) / w;
          float a = (1.0 - smoothstep(0.45, 1.55, line)) * 0.42;
          float f5 = f / 5.0;
          float w5 = max(fwidth(f5), 1e-5);
          float line5 = abs(fract(f5 + 0.5) - 0.5) / w5;
          float a5 = (1.0 - smoothstep(0.40, 1.25, line5)) * 0.48;
          float contour = clamp(max(a, a5), 0.0, 1.0);
          // 叠卫星影像时减弱等高线，避免「照片上画线」的脏感
          col = mix(col, vec3(0.03, 0.05, 0.07), contour * (1.0 - 0.55 * uHasImagery));
        }

        if (uPlanView > 0.5) {
          gl_FragColor = vec4(col, uOpacity);
          #include <colorspace_fragment>
          return;
        }

        // 光照：直射（受地形自阴影调制） + 天光 + 背光侧的冷色补光
        float shadowFactor = mix(1.0, vShadow, uShadowOn);
        vec3 sun = uSunColor * diff * mix(0.14, 1.0, shadowFactor) * (0.12 + 0.88 * uDaylight) * 3.1;
        vec3 ambient = uAmbient * (0.5 + 0.5 * N.y);
        vec3 bounce = vec3(0.05, 0.055, 0.07) * clamp(-ndl, 0.0, 1.0) * (1.0 - uDaylight * 0.6);
        vec3 lit = col * (sun + ambient + bounce);

        // 大气雾：直接采样同帧大气背景，远端融入天际线
        float dist = length(vWorldPos - cameraPosition);
        float fogAmt = 1.0 - exp(-pow(dist * uFogDensity, 1.75));
        vec3 fogCol = uFogColor;
        if (uUseSkyFog > 0.5) {
          fogCol = texture2D(uSkyTex, vScreenUv).rgb * uSkyFogGain;
        }
        lit = mix(lit, fogCol, clamp(fogAmt, 0.0, 0.94));

        // 太阳方向微弱的暖色边缘（掠射）
        float rim = pow(1.0 - clamp(dot(N, normalize(cameraPosition - vWorldPos)), 0.0, 1.0), 3.0);
        lit += uSunColor * rim * 0.05 * uDaylight;

        gl_FragColor = vec4(lit, uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
      uSunColor: { value: new THREE.Color(1, 0.95, 0.86) },
      uFogColor: { value: new THREE.Color(0.55, 0.62, 0.66) },
      uAmbient: { value: new THREE.Color(0.35, 0.42, 0.48) },
      uDaylight: { value: 0.85 },
      uFogDensity: { value: 0.000042 },
      uSkyFogGain: { value: 1.0 },
      uUseSkyFog: { value: 0 },
      uHasImagery: { value: 0 },
      uUnlitImagery: { value: 0 },
      uPlanView: { value: 0 },
      uShowContour: { value: 1 },
      uContourInterval: { value: 50 },
      uMinElev: { value: 0 },
      uMaxElev: { value: 1000 },
      uSkyTex: { value: null },
      uImagery: { value: null },
      uOpacity: { value: 1 },
      uShadowOn: { value: 1 },
      uExaggeration: { value: 1 },
    },
  })
}
