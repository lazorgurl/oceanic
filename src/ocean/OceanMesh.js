import * as THREE from 'three';

const vertexShader = /* glsl */ `
uniform sampler2D u_displacement;
uniform float u_size;

varying vec3 vWorldPosition;
varying vec2 vUv;

void main() {
  vUv = uv;

  vec3 displacement = texture2D(u_displacement, uv).rgb;

  vec3 pos = position;
  pos.x += displacement.r;
  pos.y += displacement.g;
  pos.z += displacement.b;

  vWorldPosition = (modelMatrix * vec4(pos, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D u_displacement;
uniform sampler2D u_normalMap;
uniform vec3 u_sunDirection;
uniform vec3 u_moonDirection;
uniform float u_sunIntensity;
uniform float u_moonIntensity;
uniform float u_time;
uniform float u_size;
uniform float u_sssStrength;
uniform float u_foamStrength;
uniform vec3 u_deepColor;
uniform vec3 u_shallowColor;
uniform vec3 u_fogColor;

varying vec3 vWorldPosition;
varying vec2 vUv;

float fresnel(float cosTheta, float F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 getSkyColor(vec3 dir) {
  float y = max(dir.y, 0.0);

  // ---- Day sky ----
  vec3 skyBlue  = vec3(0.15, 0.35, 0.65);
  vec3 horizon  = vec3(0.60, 0.70, 0.85);
  vec3 daySky = mix(horizon, skyBlue, pow(y, 0.4));

  float sunDot = max(dot(dir, u_sunDirection), 0.0);
  daySky += vec3(1.0, 0.9, 0.7)  * pow(sunDot, 512.0);
  daySky += vec3(1.0, 0.8, 0.5)  * pow(sunDot, 64.0) * 0.3;
  daySky += vec3(1.0, 0.7, 0.4)  * pow(sunDot, 8.0)  * 0.1;

  // ---- Night sky ----
  vec3 nightSky = mix(vec3(0.005, 0.007, 0.02), vec3(0.001, 0.001, 0.005), pow(y, 0.5));

  float moonDot = max(dot(dir, u_moonDirection), 0.0);
  nightSky += vec3(0.9, 0.92, 1.0) * pow(moonDot, 512.0) * 0.4;
  nightSky += vec3(0.3, 0.35, 0.5) * pow(moonDot, 32.0)  * 0.12;
  nightSky += vec3(0.1, 0.12, 0.2) * pow(moonDot, 4.0)   * 0.04;

  // Blend based on sun intensity
  return mix(nightSky, daySky, u_sunIntensity);
}

void main() {
  vec3 V = normalize(cameraPosition - vWorldPosition);

  vec3 N = texture2D(u_normalMap, vUv).rgb * 2.0 - 1.0;
  N = normalize(N);
  if (dot(N, V) < 0.0) N = -N;

  vec3 displacement = texture2D(u_displacement, vUv).rgb;
  float waveHeight = displacement.g;

  // ---- Compute blended light (sun vs moon) ----
  float totalLight = u_sunIntensity + u_moonIntensity;
  float sunWeight = u_sunIntensity / max(totalLight, 0.001);
  vec3 lightDir = normalize(
    u_sunDirection * u_sunIntensity + u_moonDirection * u_moonIntensity
  );
  vec3 lightColor = mix(vec3(0.35, 0.4, 0.6), vec3(1.0, 0.95, 0.8), sunWeight);
  float lightPower = clamp(totalLight, 0.0, 1.0);
  // Minimum ambient so night isn't pure black
  float ambient = max(lightPower, 0.035);

  // ---- Fresnel ----
  float NdotV = max(dot(N, V), 0.0);
  float F = fresnel(NdotV, 0.02);

  // ============================================
  // REFLECTION
  // ============================================
  vec3 R = reflect(-V, N);
  vec3 skyReflection = getSkyColor(R);

  // Specular from primary light
  vec3 H = normalize(V + lightDir);
  float NdotH = max(dot(N, H), 0.0);
  float spec = pow(NdotH, 256.0);
  vec3 specular = lightColor * spec * 5.0 * lightPower;
  float spec2 = pow(NdotH, 32.0);
  specular += lightColor * spec2 * 0.15 * lightPower;

  vec3 reflection = skyReflection + specular;

  // ============================================
  // REFRACTION (water body colour)
  // ============================================
  float depthFactor = pow(NdotV, 0.5);
  vec3 waterColor = mix(u_deepColor, u_shallowColor, depthFactor) * ambient;

  // ---- Subsurface scattering (scales with light) ----
  vec3 H_sss = normalize(lightDir + N * 0.6);
  float VdotH_sss = pow(clamp(dot(V, -H_sss), 0.0, 1.0), 3.0);
  float sss = VdotH_sss * max(0.0, waveHeight);
  vec3 sssCol = mix(vec3(0.05, 0.3, 0.35), vec3(0.1, 0.8, 0.5), sunWeight);
  vec3 sssColor = sssCol * sss * u_sssStrength * lightPower;

  float forwardScatter = pow(max(0.0, dot(V, -lightDir)), 4.0);
  float thickness = clamp(waveHeight * 0.5 + 0.5, 0.0, 1.0);
  sssColor += sssCol * forwardScatter * thickness * u_sssStrength * 0.3 * lightPower;

  vec3 refraction = waterColor + sssColor;

  // ============================================
  // FOAM
  // ============================================
  float foam = texture2D(u_normalMap, vUv).a;
  foam = smoothstep(0.0, 0.5, foam) * u_foamStrength;
  vec3 foamColor = lightColor * ambient * 0.9;

  // ============================================
  // FINAL COMPOSITION
  // ============================================
  vec3 color = mix(refraction, reflection, F);
  color = mix(color, foamColor, clamp(foam * 0.7, 0.0, 1.0));

  // Aerial perspective / distance fog
  float dist = length(vWorldPosition - cameraPosition);
  float fogFactor = 1.0 - exp(-dist * 0.0003);
  color = mix(color, u_fogColor * ambient, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(color, 1.0);
}
`;

export class OceanMesh {
  constructor(params = {}) {
    const size     = params.size     ?? 2000;
    const segments = params.segments ?? 256;
    const tiles    = params.tiles    ?? 3;

    this.uniforms = {
      u_displacement:   { value: null },
      u_normalMap:      { value: null },
      u_sunDirection:   { value: new THREE.Vector3(0.5, 0.3, 0.5).normalize() },
      u_moonDirection:  { value: new THREE.Vector3(-0.5, 0.3, -0.5).normalize() },
      u_sunIntensity:   { value: 1.0 },
      u_moonIntensity:  { value: 0.0 },
      u_time:           { value: 0 },
      u_size:           { value: size },
      u_sssStrength:    { value: 0.2 },
      u_foamStrength:   { value: 1.0 },
      u_deepColor:      { value: new THREE.Color(0.01, 0.04, 0.08) },
      u_shallowColor:   { value: new THREE.Color(0.02, 0.15, 0.12) },
      u_fogColor:       { value: new THREE.Color(0.50, 0.60, 0.75) },
    };

    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
    });

    this.group = new THREE.Group();
    this.group.name = 'OceanMesh';
    const halfGrid = Math.floor(tiles / 2);
    const baseGeometry = new THREE.PlaneGeometry(size, size, segments, segments);
    baseGeometry.rotateX(-Math.PI / 2);

    this._tileMeshes = [];
    for (let tx = -halfGrid; tx <= halfGrid; tx++) {
      for (let tz = -halfGrid; tz <= halfGrid; tz++) {
        const tileMesh = new THREE.Mesh(baseGeometry, material);
        tileMesh.position.set(tx * size, 0, tz * size);
        tileMesh.frustumCulled = false;
        this.group.add(tileMesh);
        this._tileMeshes.push(tileMesh);
      }
    }

    this.mesh = this.group;
    this._material = material;
    this._geometry = baseGeometry;
  }

  update(time, simulation, camera) {
    const u = this.uniforms;
    u.u_time.value = time;

    if (simulation) {
      if (simulation.displacementMap) {
        const tex = simulation.displacementMap;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        u.u_displacement.value = tex;
      }
      if (simulation.normalMap) {
        const tex = simulation.normalMap;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        u.u_normalMap.value = tex;
      }
    }

    if (camera) {
      const tileSize = u.u_size.value;
      const cx = Math.round(camera.position.x / tileSize) * tileSize;
      const cz = Math.round(camera.position.z / tileSize) * tileSize;
      this.group.position.set(cx, 0, cz);
    }
  }

  dispose() {
    this._geometry.dispose();
    this._material.dispose();
    for (const m of this._tileMeshes) this.group.remove(m);
    this._tileMeshes.length = 0;
  }
}
