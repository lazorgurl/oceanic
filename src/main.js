import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import GUI from 'lil-gui';
import { OceanSimulation } from './ocean/OceanSimulation.js';
import { OceanMesh } from './ocean/OceanMesh.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.appendChild(renderer.domElement);

// ---------------------------------------------------------------------------
// Scene / Camera / Controls
// ---------------------------------------------------------------------------

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a1628);
scene.fog = new THREE.FogExp2(0x8eaabb, 0.00015);

const camera = new THREE.PerspectiveCamera(
  60, window.innerWidth / window.innerHeight, 1, 20000
);
camera.position.set(0, 100, 300);
camera.lookAt(0, 0, 0);
scene.add(camera); // needed so camera children (moon, stars) render

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 20;
controls.maxDistance = 2000;
controls.enableDamping = true;
controls.dampingFactor = 0.05;

// ---------------------------------------------------------------------------
// Sky (Preetham atmospheric model — daytime only, darkens at night naturally)
// ---------------------------------------------------------------------------

const sky = new Sky();
sky.scale.setScalar(10000);
scene.add(sky);

const skyUniforms = sky.material.uniforms;
skyUniforms['turbidity'].value = 2;
skyUniforms['rayleigh'].value = 1;
skyUniforms['mieCoefficient'].value = 0.005;
skyUniforms['mieDirectionalG'].value = 0.8;

// ---------------------------------------------------------------------------
// Stars (visible at night, fade during day)
// ---------------------------------------------------------------------------

const starCount = 4000;
const starPos = new Float32Array(starCount * 3);
for (let i = 0; i < starCount; i++) {
  const theta = Math.random() * Math.PI * 2;
  const phi = Math.acos(Math.random()); // upper hemisphere only
  const r = 9500;
  starPos[i * 3]     = r * Math.sin(phi) * Math.cos(theta);
  starPos[i * 3 + 1] = r * Math.cos(phi);
  starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
const starMat = new THREE.PointsMaterial({
  color: 0xffffff, size: 1.5, sizeAttenuation: false,
  transparent: true, opacity: 0,
  depthTest: false, depthWrite: false, fog: false,
});
const starsMesh = new THREE.Points(starGeo, starMat);
camera.add(starsMesh); // follow camera so no parallax

// ---------------------------------------------------------------------------
// Moon
// ---------------------------------------------------------------------------

const moonGeo = new THREE.SphereGeometry(40, 32, 32);
const moonMat = new THREE.MeshBasicMaterial({
  color: 0xfff8e8, fog: false, transparent: true, opacity: 0,
});
const moonObj = new THREE.Mesh(moonGeo, moonMat);
moonObj.visible = false;
camera.add(moonObj); // follow camera

// ---------------------------------------------------------------------------
// Sun / Moon direction vectors
// ---------------------------------------------------------------------------

const sun = new THREE.Vector3();
const moonDir = new THREE.Vector3();

// ---------------------------------------------------------------------------
// Ocean
// ---------------------------------------------------------------------------

const simulation = new OceanSimulation(renderer, {
  resolution: 256,
  oceanSize: 1000,
  windSpeed: 10,
  windDirection: [1.0, 0.8],
  choppiness: 1.5,
});

const oceanMesh = new OceanMesh({
  size: 1000,
  segments: 256,
  tiles: 5,
});
scene.add(oceanMesh.mesh);

// ---------------------------------------------------------------------------
// Beaufort-based presets
// ---------------------------------------------------------------------------

const presets = {
  calm: {
    windSpeed: 3, choppiness: 0.5, foamStrength: 0.1, sssStrength: 0.3,
    turbidity: 1.5, rayleigh: 1.5, mieCoefficient: 0.003,
    deepColor: '#011020', shallowColor: '#043828',
    fogDensity: 0.0001,
  },
  moderate: {
    windSpeed: 10, choppiness: 1.5, foamStrength: 1.0, sssStrength: 0.2,
    turbidity: 2, rayleigh: 1, mieCoefficient: 0.005,
    deepColor: '#010a14', shallowColor: '#042620',
    fogDensity: 0.00015,
  },
  rough: {
    windSpeed: 18, choppiness: 2.0, foamStrength: 2.0, sssStrength: 0.12,
    turbidity: 5, rayleigh: 0.5, mieCoefficient: 0.012,
    deepColor: '#020810', shallowColor: '#031812',
    fogDensity: 0.0003,
  },
  storm: {
    windSpeed: 32, choppiness: 2.5, foamStrength: 3.0, sssStrength: 0.05,
    turbidity: 10, rayleigh: 0.15, mieCoefficient: 0.035,
    deepColor: '#030608', shallowColor: '#040c0a',
    fogDensity: 0.0006,
  },
};

// ---------------------------------------------------------------------------
// Parameters (single source of truth for GUI)
// ---------------------------------------------------------------------------

const params = {
  preset: 'moderate',
  timeOfDay: 10,
  timeSpeed: 0,
  windSpeed: 10,
  windAngle: 39,
  choppiness: 1.5,
  sssStrength: 0.2,
  foamStrength: 1.0,
  exposure: 1.0,
  deepColor: '#010a14',
  shallowColor: '#042620',
  turbidity: 2,
  rayleigh: 1,
};

// ---------------------------------------------------------------------------
// Celestial position update (sun arc + moon arc + lighting intensities)
// ---------------------------------------------------------------------------

function updateCelestials() {
  const hour = params.timeOfDay;

  // Sun arc: rises at 6, peaks (75 deg) at 12, sets at 18
  const sunAngle = ((hour - 6) / 12) * Math.PI;
  const sunElevDeg = Math.sin(sunAngle) * 75;
  const sunAzDeg = 90 + ((hour - 6) / 12) * 180;

  const sunPhi = THREE.MathUtils.degToRad(90 - sunElevDeg);
  const sunTheta = THREE.MathUtils.degToRad(sunAzDeg);
  sun.setFromSphericalCoords(1, sunPhi, sunTheta);
  skyUniforms['sunPosition'].value.copy(sun);

  // Moon arc: rises at ~18, peaks (60 deg) at 0/24, sets at ~6
  const moonAngle = ((hour - 18) / 12) * Math.PI;
  const moonElevDeg = Math.sin(moonAngle) * 60;
  const moonAzDeg = sunAzDeg + 180;

  const moonPhi = THREE.MathUtils.degToRad(90 - moonElevDeg);
  const moonTheta = THREE.MathUtils.degToRad(moonAzDeg);
  moonDir.setFromSphericalCoords(1, moonPhi, moonTheta);

  // Light intensities (smooth fade around horizon)
  const sunIntensity = smoothstep(-5, 15, sunElevDeg);
  const moonIntensity = smoothstep(-5, 15, moonElevDeg) * 0.15;
  const daylight = smoothstep(-5, 10, sunElevDeg);

  // Push to ocean shader
  const u = oceanMesh.uniforms;
  u.u_sunDirection.value.copy(sun);
  u.u_moonDirection.value.copy(moonDir);
  u.u_sunIntensity.value = sunIntensity;
  u.u_moonIntensity.value = moonIntensity;

  // Moon mesh (in camera-local space)
  moonObj.position.copy(moonDir).multiplyScalar(5000);
  moonObj.visible = moonElevDeg > -5;
  moonMat.opacity = smoothstep(-5, 5, moonElevDeg);

  // Stars (fade in at dusk, out at dawn)
  starMat.opacity = Math.max(0, 1 - daylight * 1.5) * 0.8;

  // Exposure adapts to available light
  const lightLevel = Math.max(daylight, moonIntensity * 3);
  renderer.toneMappingExposure = THREE.MathUtils.lerp(
    0.12, params.exposure, Math.max(lightLevel, 0.08)
  );

  // Fog colour + ocean fog colour darken at night
  const fogDay = new THREE.Color(0.5, 0.6, 0.75);
  const fogNight = new THREE.Color(0.005, 0.008, 0.02);
  scene.fog.color.copy(fogDay).lerp(fogNight, 1 - daylight);
  u.u_fogColor.value.copy(scene.fog.color);

  // Scene background (visible behind sky dome when it goes dark)
  const bgDay = new THREE.Color(0x0a1628);
  const bgNight = new THREE.Color(0x010208);
  scene.background.copy(bgDay).lerp(bgNight, 1 - daylight);
}

// ---------------------------------------------------------------------------
// Preset application
// ---------------------------------------------------------------------------

function applyPreset(name) {
  const p = presets[name];
  if (!p) return;
  params.preset = name;

  params.windSpeed = p.windSpeed;
  params.choppiness = p.choppiness;
  params.foamStrength = p.foamStrength;
  params.sssStrength = p.sssStrength;
  params.turbidity = p.turbidity;
  params.rayleigh = p.rayleigh;
  params.deepColor = p.deepColor;
  params.shallowColor = p.shallowColor;

  const rad = THREE.MathUtils.degToRad(params.windAngle);
  simulation.rebuild({
    windSpeed: p.windSpeed,
    windDirection: [Math.cos(rad), Math.sin(rad)],
  });
  simulation.setChoppiness(p.choppiness);

  oceanMesh.uniforms.u_foamStrength.value = p.foamStrength;
  oceanMesh.uniforms.u_sssStrength.value = p.sssStrength;
  oceanMesh.uniforms.u_deepColor.value.set(p.deepColor);
  oceanMesh.uniforms.u_shallowColor.value.set(p.shallowColor);

  skyUniforms['turbidity'].value = p.turbidity;
  skyUniforms['rayleigh'].value = p.rayleigh;
  skyUniforms['mieCoefficient'].value = p.mieCoefficient;

  scene.fog.density = p.fogDensity;

  gui.controllersRecursive().forEach((c) => c.updateDisplay());
}

// ---------------------------------------------------------------------------
// GUI
// ---------------------------------------------------------------------------

const gui = new GUI({ title: 'Oceanic' });

gui.add(params, 'preset', Object.keys(presets)).name('Preset').onChange(applyPreset);

const timeFolder = gui.addFolder('Time of Day');
const timeCtrl = timeFolder
  .add(params, 'timeOfDay', 0, 24, 0.05)
  .name('Hour')
  .onChange(updateCelestials);
timeFolder.add(params, 'timeSpeed', 0, 60, 1).name('Speed (h/min)');

const wavesFolder = gui.addFolder('Waves');
wavesFolder
  .add(params, 'windSpeed', 1, 40, 0.5)
  .name('Wind Speed (m/s)')
  .onChange(() => {
    const rad = THREE.MathUtils.degToRad(params.windAngle);
    simulation.rebuild({
      windSpeed: params.windSpeed,
      windDirection: [Math.cos(rad), Math.sin(rad)],
    });
  });
wavesFolder.add(params, 'windAngle', 0, 360, 1).name('Wind Angle').onChange(() => {
  const rad = THREE.MathUtils.degToRad(params.windAngle);
  simulation.rebuild({ windDirection: [Math.cos(rad), Math.sin(rad)] });
});
wavesFolder.add(params, 'choppiness', 0, 3, 0.1).name('Choppiness').onChange(() => {
  simulation.setChoppiness(params.choppiness);
});

const renderFolder = gui.addFolder('Rendering');
renderFolder.add(params, 'sssStrength', 0, 1, 0.01).name('SSS').onChange(() => {
  oceanMesh.uniforms.u_sssStrength.value = params.sssStrength;
});
renderFolder.add(params, 'foamStrength', 0, 3, 0.1).name('Foam').onChange(() => {
  oceanMesh.uniforms.u_foamStrength.value = params.foamStrength;
});
renderFolder
  .add(params, 'exposure', 0.1, 3, 0.05)
  .name('Exposure')
  .onChange(updateCelestials);
renderFolder.addColor(params, 'deepColor').name('Deep Color').onChange(() => {
  oceanMesh.uniforms.u_deepColor.value.set(params.deepColor);
});
renderFolder.addColor(params, 'shallowColor').name('Shallow Color').onChange(() => {
  oceanMesh.uniforms.u_shallowColor.value.set(params.shallowColor);
});

const skyFolder = gui.addFolder('Sky');
skyFolder.add(params, 'turbidity', 0, 10, 0.1).name('Turbidity').onChange(() => {
  skyUniforms['turbidity'].value = params.turbidity;
});
skyFolder.add(params, 'rayleigh', 0, 4, 0.1).name('Rayleigh').onChange(() => {
  skyUniforms['rayleigh'].value = params.rayleigh;
});

// Collapse less-used folders by default
renderFolder.close();
skyFolder.close();

// Set initial state
updateCelestials();

// ---------------------------------------------------------------------------
// Animation loop
// ---------------------------------------------------------------------------

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const delta = clock.getDelta();
  const elapsed = clock.getElapsedTime();

  // Advance time-of-day
  if (params.timeSpeed > 0) {
    params.timeOfDay = (params.timeOfDay + (delta * params.timeSpeed) / 60) % 24;
    updateCelestials();
    timeCtrl.updateDisplay();
  }

  controls.update();
  simulation.update(elapsed);
  oceanMesh.update(elapsed, simulation, camera);

  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
}

animate();

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
