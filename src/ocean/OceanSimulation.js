import * as THREE from 'three';

// ---------------------------------------------------------------------------
// GLSL Shaders (inlined as template literals)
// ---------------------------------------------------------------------------

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const TIME_SPECTRUM_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D u_h0;
uniform sampler2D u_h0conj;
uniform float u_time;
uniform float u_N;
uniform float u_oceanSize;
uniform int u_outputMode; // 0 = height + dx, 1 = dz

const float PI = 3.141592653589793;
const float g = 9.81;

vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 cconj(vec2 a) {
  return vec2(a.x, -a.y);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_N;
  vec4 h0val  = texture2D(u_h0, uv);
  vec4 h0cval = texture2D(u_h0conj, uv);

  vec2 h0k  = h0val.rg;
  vec2 h0mk = h0cval.rg;

  float n = gl_FragCoord.x - u_N * 0.5;
  float m = gl_FragCoord.y - u_N * 0.5;
  vec2 k = vec2(2.0 * PI * n / u_oceanSize, 2.0 * PI * m / u_oceanSize);
  float kLen = length(k);

  float w = sqrt(g * max(kLen, 0.0001));
  float wt = w * u_time;

  vec2 expPlus  = vec2(cos(wt), sin(wt));
  vec2 expMinus = vec2(cos(wt), -sin(wt));

  // h(k,t) = h0(k)*exp(iwt) + conj(h0(-k))*exp(-iwt)
  vec2 hkt = cmul(h0k, expPlus) + cmul(cconj(h0mk), expMinus);

  if (u_outputMode == 0) {
    // Pack: RG = height spectrum, BA = dx displacement spectrum
    // dx = -i * kx / |k| * h(k,t)
    vec2 dx;
    if (kLen < 0.0001) {
      dx = vec2(0.0);
    } else {
      vec2 neg_i = vec2(0.0, -1.0);
      dx = cmul(neg_i, hkt) * (k.x / kLen);
    }
    gl_FragColor = vec4(hkt, dx);
  } else {
    // Pack: RG = dz displacement spectrum, BA = 0
    vec2 dz;
    if (kLen < 0.0001) {
      dz = vec2(0.0);
    } else {
      vec2 neg_i = vec2(0.0, -1.0);
      dz = cmul(neg_i, hkt) * (k.y / kLen);
    }
    gl_FragColor = vec4(dz, 0.0, 0.0);
  }
}
`;

const BUTTERFLY_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D u_butterfly;
uniform sampler2D u_input;
uniform float u_stage;
uniform float u_direction; // 0 = horizontal, 1 = vertical
uniform float u_N;
uniform float u_logN;

void main() {
  // gl_FragCoord gives pixel centers (0.5, 1.5, 2.5, ...)
  // Dividing by N gives texel centers for the source texture
  // For the butterfly LUT, use the same pixel-center values
  float index = (u_direction == 0.0) ? gl_FragCoord.x : gl_FragCoord.y;

  vec4 butterfly = texture2D(u_butterfly, vec2(
    index / u_N,
    (u_stage + 0.5) / u_logN
  ));

  float idxA = butterfly.r;
  float idxB = butterfly.g;
  vec2 tw = butterfly.ba;

  vec2 uvA, uvB;
  if (u_direction == 0.0) {
    uvA = vec2((idxA + 0.5) / u_N, gl_FragCoord.y / u_N);
    uvB = vec2((idxB + 0.5) / u_N, gl_FragCoord.y / u_N);
  } else {
    uvA = vec2(gl_FragCoord.x / u_N, (idxA + 0.5) / u_N);
    uvB = vec2(gl_FragCoord.x / u_N, (idxB + 0.5) / u_N);
  }

  vec4 a = texture2D(u_input, uvA);
  vec4 b = texture2D(u_input, uvB);

  // Complex multiply twiddle * b for each packed complex pair
  vec4 tb;
  tb.r = tw.x * b.r - tw.y * b.g;
  tb.g = tw.x * b.g + tw.y * b.r;
  tb.b = tw.x * b.b - tw.y * b.a;
  tb.a = tw.x * b.a + tw.y * b.b;

  gl_FragColor = a + tb;
}
`;

const ASSEMBLY_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D u_fftA; // RG = height, BA = dx
uniform sampler2D u_fftB; // RG = dz
uniform float u_N;
uniform float u_choppiness;
uniform float u_oceanSize;
uniform int u_outputMode; // 0 = displacement, 1 = normal

void main() {
  vec2 uv = gl_FragCoord.xy / u_N;
  vec4 dataA = texture2D(u_fftA, uv);
  vec4 dataB = texture2D(u_fftB, uv);

  // Sign correction: (-1)^(x+y) for frequency centering
  float ix = gl_FragCoord.x - 0.5;
  float iy = gl_FragCoord.y - 0.5;
  float sign = 1.0 - 2.0 * mod(ix + iy, 2.0);

  float invNN = 1.0 / (u_N * u_N);

  float height = dataA.r * sign * invNN;
  float dx     = dataA.b * sign * invNN;
  float dz     = dataB.r * sign * invNN;

  if (u_outputMode == 0) {
    // Displacement: RGB = (dx * choppiness, height, dz * choppiness)
    gl_FragColor = vec4(
      dx * u_choppiness,
      height,
      dz * u_choppiness,
      1.0
    );
  } else {
    // Normal computation from finite differences
    float texel = 1.0 / u_N;
    float hL = texture2D(u_fftA, uv + vec2(-texel, 0.0)).r *
               (1.0 - 2.0 * mod(ix - 1.0 + iy, 2.0)) * invNN;
    float hR = texture2D(u_fftA, uv + vec2( texel, 0.0)).r *
               (1.0 - 2.0 * mod(ix + 1.0 + iy, 2.0)) * invNN;
    float hD = texture2D(u_fftA, uv + vec2(0.0, -texel)).r *
               (1.0 - 2.0 * mod(ix + iy - 1.0, 2.0)) * invNN;
    float hU = texture2D(u_fftA, uv + vec2(0.0,  texel)).r *
               (1.0 - 2.0 * mod(ix + iy + 1.0, 2.0)) * invNN;

    float spatialStep = u_oceanSize / u_N;
    vec3 normal = normalize(vec3(
      (hL - hR) / (2.0 * spatialStep),
      1.0,
      (hD - hU) / (2.0 * spatialStep)
    ));

    // Foam: approximate Jacobian from horizontal displacement divergence
    float dxL = texture2D(u_fftA, uv + vec2(-texel, 0.0)).b *
                (1.0 - 2.0 * mod(ix - 1.0 + iy, 2.0)) * invNN * u_choppiness;
    float dxR = texture2D(u_fftA, uv + vec2( texel, 0.0)).b *
                (1.0 - 2.0 * mod(ix + 1.0 + iy, 2.0)) * invNN * u_choppiness;
    float dzD = texture2D(u_fftB, uv + vec2(0.0, -texel)).r *
                (1.0 - 2.0 * mod(ix + iy - 1.0, 2.0)) * invNN * u_choppiness;
    float dzU = texture2D(u_fftB, uv + vec2(0.0,  texel)).r *
                (1.0 - 2.0 * mod(ix + iy + 1.0, 2.0)) * invNN * u_choppiness;

    float dDxdx = (dxR - dxL) / (2.0 * spatialStep);
    float dDzdz = (dzU - dzD) / (2.0 * spatialStep);
    float jacobian = (1.0 + dDxdx) * (1.0 + dDzdz);
    float foam = clamp(-jacobian, 0.0, 1.0);

    gl_FragColor = vec4(normal * 0.5 + 0.5, foam);
  }
}
`;

// ---------------------------------------------------------------------------
// ShaderPass — full-screen quad helper
// ---------------------------------------------------------------------------

class ShaderPass {
  constructor(renderer, fragmentShader, uniforms = {}) {
    this.renderer = renderer;

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
    });

    const plane = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(plane, this.material);

    this.scene = new THREE.Scene();
    this.scene.add(mesh);
  }

  render(target) {
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.material.dispose();
    this.scene.children[0].geometry.dispose();
  }
}

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------

/**
 * Box-Muller transform: produces two independent standard-normal values.
 */
function gaussianRandom() {
  let u1 = 0;
  let u2 = 0;
  // Avoid log(0)
  while (u1 === 0) u1 = Math.random();
  while (u2 === 0) u2 = Math.random();
  const mag = Math.sqrt(-2.0 * Math.log(u1));
  const angle = 2.0 * Math.PI * u2;
  return { a: mag * Math.cos(angle), b: mag * Math.sin(angle) };
}

/**
 * Create a WebGLRenderTarget suitable for FFT computation (nearest filter, float).
 */
function createComputeTarget(size) {
  return new THREE.WebGLRenderTarget(size, size, {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

/**
 * Create a render target for the final output maps (linear filter for smooth sampling).
 */
function createOutputTarget(size) {
  return new THREE.WebGLRenderTarget(size, size, {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

// ---------------------------------------------------------------------------
// OceanSimulation
// ---------------------------------------------------------------------------

export class OceanSimulation {
  constructor(renderer, params = {}) {
    this.renderer = renderer;

    this.resolution = params.resolution ?? 256;
    this.oceanSize = params.oceanSize ?? 1000;
    this.windSpeed = params.windSpeed ?? 10;
    this.windDirection = params.windDirection ?? [1, 0.5];
    this.choppiness = params.choppiness ?? 1.5;

    const N = this.resolution;
    this.logN = Math.log2(N);

    // --- CPU precomputation ---
    this._buildInitialSpectrum();
    this._buildButterflyTexture();

    // --- Render targets ---
    // Ping-pong targets for FFT pipeline A (height + dx)
    this.pingpongA = [createComputeTarget(N), createComputeTarget(N)];
    // Ping-pong targets for FFT pipeline B (dz)
    this.pingpongB = [createComputeTarget(N), createComputeTarget(N)];

    // Final output maps
    this._displacementTarget = createOutputTarget(N);
    this._normalTarget = createOutputTarget(N);

    // --- Shader passes ---
    this._buildTimeSpectrumPasses();
    this._buildButterflyPass();
    this._buildAssemblyPasses();
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  update(time) {
    const N = this.resolution;
    const logN = this.logN;

    // 1. Time spectrum pass — pipeline A (height + dx)
    this.timeSpectrumPassA.material.uniforms.u_time.value = time;
    this.timeSpectrumPassA.render(this.pingpongA[0]);

    // 2. Time spectrum pass — pipeline B (dz)
    this.timeSpectrumPassB.material.uniforms.u_time.value = time;
    this.timeSpectrumPassB.render(this.pingpongB[0]);

    // 3. FFT butterfly passes for pipeline A
    let readA = 0;
    for (let stage = 0; stage < logN; stage++) {
      const writeA = 1 - readA;
      this._runButterfly(this.pingpongA[readA], this.pingpongA[writeA], stage, 0);
      readA = writeA;
    }
    for (let stage = 0; stage < logN; stage++) {
      const writeA = 1 - readA;
      this._runButterfly(this.pingpongA[readA], this.pingpongA[writeA], stage, 1);
      readA = writeA;
    }

    // 4. FFT butterfly passes for pipeline B
    let readB = 0;
    for (let stage = 0; stage < logN; stage++) {
      const writeB = 1 - readB;
      this._runButterfly(this.pingpongB[readB], this.pingpongB[writeB], stage, 0);
      readB = writeB;
    }
    for (let stage = 0; stage < logN; stage++) {
      const writeB = 1 - readB;
      this._runButterfly(this.pingpongB[readB], this.pingpongB[writeB], stage, 1);
      readB = writeB;
    }

    // 5. Assembly — displacement
    const uniforms = this.assemblyPass.material.uniforms;
    uniforms.u_fftA.value = this.pingpongA[readA].texture;
    uniforms.u_fftB.value = this.pingpongB[readB].texture;
    uniforms.u_outputMode.value = 0;
    this.assemblyPass.render(this._displacementTarget);

    // 6. Assembly — normals
    uniforms.u_outputMode.value = 1;
    this.assemblyPass.render(this._normalTarget);

    this.renderer.setRenderTarget(null);
  }

  setChoppiness(value) {
    this.choppiness = value;
    this.assemblyPass.material.uniforms.u_choppiness.value = value;
  }

  rebuild(params = {}) {
    if (params.windSpeed !== undefined) this.windSpeed = params.windSpeed;
    if (params.windDirection !== undefined) this.windDirection = params.windDirection;
    if (params.oceanSize !== undefined) {
      this.oceanSize = params.oceanSize;
      this.timeSpectrumPassA.material.uniforms.u_oceanSize.value = params.oceanSize;
      this.timeSpectrumPassB.material.uniforms.u_oceanSize.value = params.oceanSize;
      this.assemblyPass.material.uniforms.u_oceanSize.value = params.oceanSize;
    }

    // Dispose old spectrum textures
    this.h0Texture.dispose();
    this.h0ConjTexture.dispose();

    // Rebuild spectrum
    this._buildInitialSpectrum();

    // Update time spectrum pass uniforms to point to new textures
    this.timeSpectrumPassA.material.uniforms.u_h0.value = this.h0Texture;
    this.timeSpectrumPassA.material.uniforms.u_h0conj.value = this.h0ConjTexture;
    this.timeSpectrumPassB.material.uniforms.u_h0.value = this.h0Texture;
    this.timeSpectrumPassB.material.uniforms.u_h0conj.value = this.h0ConjTexture;
  }

  get displacementMap() {
    return this._displacementTarget.texture;
  }

  get normalMap() {
    return this._normalTarget.texture;
  }

  dispose() {
    this.pingpongA[0].dispose();
    this.pingpongA[1].dispose();
    this.pingpongB[0].dispose();
    this.pingpongB[1].dispose();
    this._displacementTarget.dispose();
    this._normalTarget.dispose();

    this.h0Texture.dispose();
    this.h0ConjTexture.dispose();
    this.butterflyTexture.dispose();

    this.timeSpectrumPassA.dispose();
    this.timeSpectrumPassB.dispose();
    this.butterflyPass.dispose();
    this.assemblyPass.dispose();
  }

  // -----------------------------------------------------------------------
  // CPU precomputation: initial Phillips spectrum
  // -----------------------------------------------------------------------

  _buildInitialSpectrum() {
    const N = this.resolution;
    const g = 9.81;
    const A = 4.0;
    const V = this.windSpeed;
    const L = (V * V) / g; // largest possible wavelength
    const l = L / 1000; // small wave suppression cutoff

    const wDir = new Float64Array(this.windDirection);
    const wLen = Math.sqrt(wDir[0] * wDir[0] + wDir[1] * wDir[1]);
    wDir[0] /= wLen;
    wDir[1] /= wLen;

    const h0Data = new Float32Array(N * N * 4);
    const h0ConjData = new Float32Array(N * N * 4);

    for (let m = 0; m < N; m++) {
      for (let n = 0; n < N; n++) {
        const kx = (2.0 * Math.PI / this.oceanSize) * (n - N / 2);
        const kz = (2.0 * Math.PI / this.oceanSize) * (m - N / 2);
        const kLen = Math.sqrt(kx * kx + kz * kz);

        let phillips = 0;
        if (kLen > 0.0001) {
          const kHat = [kx / kLen, kz / kLen];
          const wDotK = kHat[0] * wDir[0] + kHat[1] * wDir[1];
          const k2 = kLen * kLen;
          const kL = kLen * L;

          phillips =
            A *
            (Math.exp(-1.0 / (kL * kL)) / (k2 * k2)) *
            (wDotK * wDotK) *
            Math.exp(-k2 * l * l);
        }

        const sqrtPhillips = Math.sqrt(Math.max(phillips, 0));
        const { a: gr1, b: gi1 } = gaussianRandom();

        const h0Re = (1.0 / Math.sqrt(2.0)) * gr1 * sqrtPhillips;
        const h0Im = (1.0 / Math.sqrt(2.0)) * gi1 * sqrtPhillips;

        const idx = (m * N + n) * 4;
        h0Data[idx + 0] = h0Re;
        h0Data[idx + 1] = h0Im;
        h0Data[idx + 2] = 0;
        h0Data[idx + 3] = 0;

        // Conjugate for -k: index at (N-m mod N, N-n mod N)
        const cm = (N - m) % N;
        const cn = (N - n) % N;
        const conjIdx = (cm * N + cn) * 4;
        h0ConjData[conjIdx + 0] = h0Re;
        h0ConjData[conjIdx + 1] = h0Im;
        h0ConjData[conjIdx + 2] = 0;
        h0ConjData[conjIdx + 3] = 0;
      }
    }

    // Zero DC component
    const dcIdx = ((N / 2) * N + N / 2) * 4;
    h0Data[dcIdx] = 0;
    h0Data[dcIdx + 1] = 0;
    h0ConjData[dcIdx] = 0;
    h0ConjData[dcIdx + 1] = 0;

    this.h0Texture = new THREE.DataTexture(
      h0Data, N, N, THREE.RGBAFormat, THREE.FloatType
    );
    this.h0Texture.needsUpdate = true;
    this.h0Texture.minFilter = THREE.NearestFilter;
    this.h0Texture.magFilter = THREE.NearestFilter;
    this.h0Texture.wrapS = THREE.RepeatWrapping;
    this.h0Texture.wrapT = THREE.RepeatWrapping;

    this.h0ConjTexture = new THREE.DataTexture(
      h0ConjData, N, N, THREE.RGBAFormat, THREE.FloatType
    );
    this.h0ConjTexture.needsUpdate = true;
    this.h0ConjTexture.minFilter = THREE.NearestFilter;
    this.h0ConjTexture.magFilter = THREE.NearestFilter;
    this.h0ConjTexture.wrapS = THREE.RepeatWrapping;
    this.h0ConjTexture.wrapT = THREE.RepeatWrapping;
  }

  // -----------------------------------------------------------------------
  // CPU precomputation: butterfly lookup texture
  // -----------------------------------------------------------------------

  _buildButterflyTexture() {
    const N = this.resolution;
    const logN = this.logN;

    // Bit-reversal permutation
    const bitReversed = new Uint32Array(N);
    for (let i = 0; i < N; i++) {
      let rev = 0;
      let val = i;
      for (let bit = 0; bit < logN; bit++) {
        rev = (rev << 1) | (val & 1);
        val >>= 1;
      }
      bitReversed[i] = rev;
    }

    // Butterfly texture: N x logN, RGBA float
    // R = indexA, G = indexB, BA = twiddle (re, im)
    const data = new Float32Array(N * logN * 4);

    for (let stage = 0; stage < logN; stage++) {
      const span = 1 << (stage + 1); // size of the butterfly group
      const halfSpan = span >> 1;

      for (let j = 0; j < N; j++) {
        const group = Math.floor(j / span);
        const posInGroup = j % span;
        const isTop = posInGroup < halfSpan;

        let idxA, idxB;

        if (stage === 0) {
          // First stage uses bit-reversed indices
          if (isTop) {
            idxA = bitReversed[j];
            idxB = bitReversed[j + halfSpan];
          } else {
            idxA = bitReversed[j - halfSpan];
            idxB = bitReversed[j];
          }
        } else {
          if (isTop) {
            idxA = group * span + posInGroup;
            idxB = group * span + posInGroup + halfSpan;
          } else {
            idxA = group * span + posInGroup - halfSpan;
            idxB = group * span + posInGroup;
          }
        }

        // Twiddle factor: exp(-2*PI*i * k / span) where k = posInGroup % halfSpan
        const k = posInGroup % halfSpan;
        const angle = 2.0 * Math.PI * k / span; // positive for IFFT
        let twRe = Math.cos(angle);
        let twIm = Math.sin(angle);

        // For bottom butterfly: negate twiddle so shader computes A + tw*B
        // top:    result = A + tw * B
        // bottom: result = A - tw * B  =>  store -tw so shader does A + (-tw)*B
        if (!isTop) {
          twRe = -twRe;
          twIm = -twIm;
        }

        const idx = (stage * N + j) * 4;
        data[idx + 0] = idxA;
        data[idx + 1] = idxB;
        data[idx + 2] = twRe;
        data[idx + 3] = twIm;
      }
    }

    this.butterflyTexture = new THREE.DataTexture(
      data, N, logN, THREE.RGBAFormat, THREE.FloatType
    );
    this.butterflyTexture.needsUpdate = true;
    this.butterflyTexture.minFilter = THREE.NearestFilter;
    this.butterflyTexture.magFilter = THREE.NearestFilter;
  }

  // -----------------------------------------------------------------------
  // Shader pass construction
  // -----------------------------------------------------------------------

  _buildTimeSpectrumPasses() {
    const N = this.resolution;

    const makeUniforms = (mode) => ({
      u_h0: { value: this.h0Texture },
      u_h0conj: { value: this.h0ConjTexture },
      u_time: { value: 0 },
      u_N: { value: N },
      u_oceanSize: { value: this.oceanSize },
      u_outputMode: { value: mode },
    });

    this.timeSpectrumPassA = new ShaderPass(
      this.renderer, TIME_SPECTRUM_SHADER, makeUniforms(0)
    );
    this.timeSpectrumPassB = new ShaderPass(
      this.renderer, TIME_SPECTRUM_SHADER, makeUniforms(1)
    );
  }

  _buildButterflyPass() {
    const N = this.resolution;

    this.butterflyPass = new ShaderPass(this.renderer, BUTTERFLY_SHADER, {
      u_butterfly: { value: this.butterflyTexture },
      u_input: { value: null },
      u_stage: { value: 0 },
      u_direction: { value: 0 },
      u_N: { value: N },
      u_logN: { value: this.logN },
    });
  }

  _buildAssemblyPasses() {
    const N = this.resolution;

    this.assemblyPass = new ShaderPass(this.renderer, ASSEMBLY_SHADER, {
      u_fftA: { value: null },
      u_fftB: { value: null },
      u_N: { value: N },
      u_choppiness: { value: this.choppiness },
      u_oceanSize: { value: this.oceanSize },
      u_outputMode: { value: 0 },
    });
  }

  // -----------------------------------------------------------------------
  // FFT butterfly execution helper
  // -----------------------------------------------------------------------

  _runButterfly(inputTarget, outputTarget, stage, direction) {
    const uniforms = this.butterflyPass.material.uniforms;
    uniforms.u_input.value = inputTarget.texture;
    uniforms.u_stage.value = stage;
    uniforms.u_direction.value = direction;
    this.butterflyPass.render(outputTarget);
  }
}
