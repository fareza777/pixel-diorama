// Procedural models for buildings, nature nodes and props. Everything is built from primitives with
// vertex colours and merged into one mesh per shared material, so a building costs 1-4 draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toon, fxMaterial, shared } from '../engine/materials.js';
import { paint, clean, jitter, pineGeometry, bushGeometry, rockGeometry, rng } from '../engine/kit.js';
import { STYLE, PAINTS } from './data.js';

// ---------------------------------------------------------------- shared materials

const MATS = {};
function sharedMat(key, make) {
  if (!MATS[key]) {
    MATS[key] = make();
    MATS[key].userData.shared = true;
  }
  return MATS[key];
}
export const mats = {
  solid: () => sharedMat('solid', () => toon('#ffffff', { vertexColors: true, noise: 0.12, noiseScale: 3.2 })),
  rough: () => sharedMat('rough', () => toon('#ffffff', { vertexColors: true, noise: 0.22, noiseScale: 5.5 })),
  smooth: () => sharedMat('smooth', () => toon('#ffffff', { vertexColors: true, noise: 0.03, snow: 0.6 })),
  leaf: () => sharedMat('leaf', () => toon('#ffffff', { vertexColors: true, ramp: 'foliage', wind: 0.05, noise: 0.18, noiseScale: 4, foliage: 1 })),
  crop: () => sharedMat('crop', () => toon('#ffffff', { vertexColors: true, ramp: 'foliage', wind: 0.9, noise: 0.1, noiseScale: 6, snow: 0.6, foliage: 0.85 })),
  win: () =>
    sharedMat('win', () =>
      toon('#ffffff', {
        vertexColors: true, noise: 0.16, noiseScale: 5,
        windows: { size: [0.25, 0.3], offset: [0.125, 0.125], frac: [0.5, 0.56], base: 0.42, top: 60, lit: 0.72 },
      }),
    ),
  glow: (color = '#ffc36b', power = 5, day = '#2a3247', always = false) =>
    sharedMat(`glow:${color}:${power}:${day}:${always}`, () => toon(day, { emissive: color, emissiveIntensity: power, lamp: !always, noise: 0, snow: 0, wet: 0 })),
  water: () => sharedMat('fwater', () => toon('#6fd0e8', { emissive: '#2a7fa8', emissiveIntensity: 0.18, noise: 0.04, snow: 0, wet: 0 })),
  waterFoam: () => sharedMat('ffoam', () => toon('#dcf6ff', { emissive: '#7ad8f0', emissiveIntensity: 0.2, noise: 0.03, snow: 0, wet: 0 })),
  fountainRipple: () =>
    sharedMat('fripple', () =>
      fxMaterial({
        vertexShader: /* glsl */`
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */`
          uniform float uTime;
          uniform float uDaylight;
          varying vec2 vUv;
          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p);
            if (r > 0.96 || r < 0.24) discard;
            float a = 0.0;
            for (int k = 0; k < 2; k++) {
              float ph = fract(uTime * 0.72 + float(k) * 0.5);
              float rad = 0.26 + ph * 0.68;
              float ring = smoothstep(0.065, 0.0, abs(r - rad));
              a += ring * (1.0 - ph) * smoothstep(0.0, 0.15, ph) * 0.68;
            }
            // gentle foam dots where the four falling spouts hit the lower basin
            for (int k = 0; k < 4; k++) {
              float ang = float(k) * 1.5707963;
              float d = length(p - vec2(cos(ang), sin(ang)) * 0.74);
              float ph = fract(uTime * 1.35 + float(k) * 0.25);
              a += smoothstep(0.055, 0.0, abs(d - ph * 0.17)) * (1.0 - ph) * 0.55;
            }
            a *= smoothstep(0.96, 0.84, r);
            if (a < 0.03) discard;
            vec3 col = mix(vec3(0.55, 0.82, 0.96), vec3(0.92, 0.99, 1.0), uDaylight);
            gl_FragColor = vec4(col, clamp(a, 0.0, 0.78));
            gNormal = vec4(0.0);
          }`,
        uniforms: { uTime: shared.uTime, uDaylight: shared.uDaylight },
      }),
    ),
};

// ---------------------------------------------------------------- builder

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

function xf(geo, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1 } = {}) {
  // yaw last, so tilted parts (roof slabs) keep their tilt when the whole roof is turned
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  geo.applyMatrix4(_m);
  return geo;
}

/** Collects painted primitives per material bucket and bakes them into a group. */
export class Builder {
  constructor() {
    this.parts = new Map();
    this.lights = [];
    this.smoke = [];
    this.keep = [];
  }
  add(bucket, geo, color, t) {
    const g = clean(geo);
    paint(g, color);
    xf(g, t);
    if (!this.parts.has(bucket)) this.parts.set(bucket, []);
    this.parts.get(bucket).push(g);
    return g;
  }
  /** box with its base at y */
  box(w, h, d, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid') {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    return this.add(bucket, g, color, { x, y, z, ...t });
  }
  cyl(rt, rb, h, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid', seg = 8) {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg);
    g.translate(0, h / 2, 0);
    return this.add(bucket, g, color, { x, y, z, ...t });
  }
  cone(r, h, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid', seg = 8) {
    const g = new THREE.ConeGeometry(r, h, seg);
    g.translate(0, h / 2, 0);
    const n = g.toNonIndexed();
    n.computeVertexNormals();
    return this.add(bucket, n, color, { x, y, z, ...t });
  }
  ball(r, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid', detail = 1) {
    const g = new THREE.IcosahedronGeometry(r, detail);
    return this.add(bucket, g, color, { x, y, z, ...t });
  }
  dome(r, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid', seg = 10) {
    const g = new THREE.SphereGeometry(r, seg, Math.max(3, seg >> 1), 0, Math.PI * 2, 0, Math.PI / 2);
    return this.add(bucket, g, color, { x, y, z, ...t });
  }
  /** triangular prism, ridge along x, base at y */
  prism(w, d, h, color, x = 0, y = 0, z = 0, t = {}, bucket = 'solid') {
    const hw = w / 2, hd = d / 2;
    const A = [-hw, 0, -hd], B = [hw, 0, -hd], C = [hw, 0, hd], D = [-hw, 0, hd], R1 = [-hw, h, 0], R2 = [hw, h, 0];
    const tris = [D, C, R2, D, R2, R1, B, A, R1, B, R1, R2, A, D, R1, C, B, R2];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
    g.computeVertexNormals();
    return this.add(bucket, g, color, { x, y, z, ...t });
  }
  /** gabled roof: wall-coloured gable ends plus two roof slabs, ridge along x */
  gable(w, d, top, wall, roof, { pitch = 0.6, over = 0.08, thick = 0.06, x = 0, z = 0, ry = 0 } = {}) {
    const rh = (d / 2) * Math.tan(pitch);
    const g = new THREE.Group();
    this.prism(w, d, rh, wall, x, top, z, { ry });
    const slabLen = (d / 2 + over) / Math.cos(pitch);
    const mid = (d / 2 + over) / 2;
    for (const s of [-1, 1]) {
      const geo = new THREE.BoxGeometry(w + over * 2, thick, slabLen);
      const lz = s * mid, ly = top + rh - mid * Math.tan(pitch) + thick * 0.6;
      // rotate the local offset with the roof
      const cx = x + Math.sin(ry) * lz, cz = z + Math.cos(ry) * lz;
      this.add('rough', geo, roof, { x: cx, y: ly, z: cz, rx: s * pitch, ry });
    }
    return top + rh;
  }
  /** four-sided pyramid roof (hip), base at y */
  hip(w, h, color, x = 0, y = 0, z = 0, bucket = 'rough') {
    const g = new THREE.ConeGeometry(w * 0.72, h, 4);
    g.translate(0, h / 2, 0);
    const n = g.toNonIndexed();
    n.computeVertexNormals();
    return this.add(bucket, n, color, { x, y, z, ry: Math.PI / 4 });
  }
  glowBox(w, h, d, color, power, x, y, z, t = {}, day = '#2a3247', always = false) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    return this.add(`glow|${color}|${power}|${day}|${always ? 1 : 0}`, g, '#ffffff', { x, y, z, ...t });
  }
  glowBall(r, color, power, x, y, z, day = '#59627a', always = false) {
    return this.add(`glow|${color}|${power}|${day}|${always ? 1 : 0}`, new THREE.IcosahedronGeometry(r, 1), '#ffffff', { x, y, z });
  }
  light(x, y, z, color = '#ffbe6b', power = 2.2) {
    this.lights.push({ pos: new THREE.Vector3(x, y, z), color, power });
  }
  /** a separate animated mesh (not merged) */
  part(obj) {
    this.keep.push(obj);
    return obj;
  }
  build() {
    const group = new THREE.Group();
    for (const [bucket, geos] of this.parts) {
      const geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      let mat;
      if (bucket.startsWith('glow|')) {
        const [, color, power, day, always] = bucket.split('|');
        mat = mats.glow(color, +power, day, always === '1');
      } else mat = (mats[bucket] || mats.solid)();
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = !bucket.startsWith('glow') && bucket !== 'crop';
      m.receiveShadow = true;
      group.add(m);
    }
    for (const k of this.keep) group.add(k);
    group.userData.lights = this.lights;
    group.userData.smoke = this.smoke;
    return group;
  }
}

// ---------------------------------------------------------------- palette helpers

const shade = (hex, k) => {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return '#' + c.getHexString();
};
export function colorsFor(biome, paintIdx = 0) {
  const st = STYLE[biome] || STYLE.desa;
  const p = PAINTS[paintIdx] || PAINTS[0];
  return { wall: p.wall || st.wall, roof: p.roof || st.roof, trim: st.trim, stone: st.stone };
}

const WOOD = '#9a6a46', WOOD_D = '#6b4a33', DARK = '#2c3140', LEAF = '#4d8f45', LEAF2 = '#3d7a4b';

// ---------------------------------------------------------------- houses by biome

function door(b, x, z, ry, color, h = 0.3, w = 0.16) {
  b.box(w, h, 0.04, color, x, 0.05, z, { ry });
}
function windowPane(b, x, y, z, ry, frame, s = 0.14) {
  b.box(s + 0.05, s + 0.05, 0.03, frame, x, y - 0.025, z, { ry });
  b.glowBox(s, s, 0.04, '#ffc36b', 4.5, x, y, z, { ry });
}

function houseCottage(b, c, level) {
  const w = 0.74, d = 0.58, wallH = 0.4 + (level - 1) * 0.24;
  b.box(w + 0.08, 0.06, d + 0.08, c.stone, 0, 0, 0, {}, 'rough');
  b.box(w, wallH, d, c.wall, 0, 0.06, 0);
  if (level >= 2) b.box(w + 0.02, 0.03, d + 0.02, c.trim, 0, 0.06 + 0.4, 0);
  const top = 0.06 + wallH;
  b.gable(w, d, top, c.wall, c.roof, { pitch: 0.62 });
  door(b, 0.16, d / 2 + 0.01, 0, c.trim);
  windowPane(b, -0.16, 0.24, d / 2 + 0.01, 0, c.trim);
  windowPane(b, w / 2 + 0.01, 0.24, 0, Math.PI / 2, c.trim);
  if (level >= 2) {
    windowPane(b, -0.16, 0.5, d / 2 + 0.01, 0, c.trim);
    windowPane(b, 0.16, 0.5, d / 2 + 0.01, 0, c.trim);
  }
  b.box(0.11, 0.3, 0.11, c.stone, -0.22, top + 0.04, -0.12, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.22, top + 0.4, -0.12));
  b.light(0.2, 0.32, d / 2 + 0.3);
  if (level >= 3) {
    // garden fence and flower boxes
    for (let k = -3; k <= 3; k++) b.box(0.03, 0.12, 0.03, '#efe6d6', k * 0.12, 0, 0.45);
    b.box(0.76, 0.025, 0.02, '#efe6d6', 0, 0.08, 0.45);
    for (let k = 0; k < 4; k++) b.ball(0.04, ['#ff8fb1', '#ffd85c', '#b58cff', '#f4f1ea'][k], -0.3 + k * 0.08, 0.06, 0.38, {}, 'leaf', 0);
  }
}

function houseCabin(b, c, level) {
  const w = 0.72, d = 0.56, wallH = 0.38 + (level - 1) * 0.22;
  b.box(w + 0.06, 0.05, d + 0.06, c.stone, 0, 0, 0, {}, 'rough');
  const logs = Math.round(wallH / 0.07);
  for (let k = 0; k < logs; k++) b.box(w + (k % 2 ? 0.04 : 0), 0.07, d + (k % 2 ? 0 : 0.04), k % 2 ? c.wall : shade(c.wall, 0.86), 0, 0.05 + k * 0.07, 0, {}, 'rough');
  const top = 0.05 + logs * 0.07;
  b.gable(w, d, top, shade(c.wall, 0.9), c.roof, { pitch: 0.78, over: 0.1 });
  door(b, 0.14, d / 2 + 0.02, 0, c.trim, 0.3);
  windowPane(b, -0.16, 0.24, d / 2 + 0.02, 0, c.trim);
  windowPane(b, w / 2 + 0.02, 0.26, 0.05, Math.PI / 2, c.trim);
  // porch
  b.box(w, 0.04, 0.2, WOOD, 0, 0.04, d / 2 + 0.1);
  for (const x of [-w / 2 + 0.03, w / 2 - 0.03]) b.box(0.035, 0.34, 0.035, WOOD_D, x, 0.05, d / 2 + 0.18);
  b.box(0.12, 0.34, 0.12, c.stone, w / 2 - 0.14, top - 0.05, -0.1, {}, 'rough');
  b.smoke.push(new THREE.Vector3(w / 2 - 0.14, top + 0.4, -0.1));
  b.light(0.15, 0.3, d / 2 + 0.35);
  if (level >= 3) for (let k = 0; k < 3; k++) b.cyl(0.035, 0.035, 0.3, '#8a5a38', -0.45, 0.04 + k * 0.07, -0.2 + k * 0.02, { rz: Math.PI / 2 });
}

function houseStilt(b, c, level) {
  const w = 0.7, d = 0.56, lift = 0.22, wallH = 0.34 + (level - 1) * 0.18;
  for (const [x, z] of [[-0.3, -0.24], [0.3, -0.24], [-0.3, 0.24], [0.3, 0.24]]) b.cyl(0.03, 0.035, lift + 0.02, WOOD_D, x, 0, z);
  b.box(w + 0.14, 0.05, d + 0.14, WOOD, 0, lift, 0);
  const stripes = 5;
  for (let k = 0; k < stripes; k++) b.box(w / stripes - 0.005, wallH, d, k % 2 ? c.wall : shade(c.wall, 0.9), -w / 2 + (k + 0.5) * (w / stripes), lift + 0.05, 0);
  b.hip(w + 0.36, 0.42 + level * 0.04, c.roof, 0, lift + 0.05 + wallH, 0);
  door(b, 0.12, d / 2 + 0.01, 0, c.trim, 0.26);
  windowPane(b, -0.16, lift + 0.2, d / 2 + 0.01, 0, c.trim, 0.12);
  windowPane(b, w / 2 + 0.01, lift + 0.2, 0, Math.PI / 2, c.trim, 0.12);
  // ladder
  for (let k = 0; k < 3; k++) b.box(0.16, 0.02, 0.03, WOOD, 0.12, 0.04 + k * 0.07, d / 2 + 0.16);
  b.light(0.12, lift + 0.3, d / 2 + 0.3);
  if (level >= 2) b.box(0.3, 0.02, 0.22, '#ffffff', -0.25, lift + 0.05, d / 2 + 0.13, {}, 'smooth');
  if (level >= 3) b.cyl(0.02, 0.02, 0.5, WOOD_D, 0.45, 0, 0.42), b.cone(0.22, 0.1, '#e94f4f', 0.45, 0.48, 0.42, {}, 'smooth', 8);
}

function houseChalet(b, c, level) {
  const w = 0.74, d = 0.6, base = 0.2, wallH = 0.3 + (level - 1) * 0.22;
  b.box(w + 0.04, base, d + 0.04, c.stone, 0, 0, 0, {}, 'rough');
  b.box(w, wallH, d, c.wall, 0, base, 0, {}, 'rough');
  const top = base + wallH;
  b.gable(d, w, top, c.wall, c.roof, { pitch: 0.95, over: 0.1, ry: Math.PI / 2 });
  door(b, 0, d / 2 + 0.02, 0, c.trim, 0.26);
  windowPane(b, -0.2, base + 0.12, d / 2 + 0.02, 0, c.trim);
  windowPane(b, 0.2, base + 0.12, d / 2 + 0.02, 0, c.trim);
  windowPane(b, 0, top + 0.12, d / 2 + 0.02, 0, c.trim, 0.12);
  // balcony
  b.box(w + 0.1, 0.03, 0.14, WOOD, 0, top - 0.02, d / 2 + 0.07);
  b.box(w + 0.1, 0.08, 0.02, WOOD_D, 0, top, d / 2 + 0.14);
  b.box(0.12, 0.42, 0.12, c.stone, -0.24, top, -0.1, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.24, top + 0.5, -0.1));
  b.light(0, 0.3, d / 2 + 0.35, '#ffb05a');
  if (level >= 3) for (let k = 0; k < 4; k++) b.cyl(0.03, 0.03, 0.22, '#7a5236', 0.46, 0.0 + k * 0.06, -0.15 + (k % 2) * 0.03, { rx: Math.PI / 2 });
}

function houseAdobe(b, c, level) {
  const w = 0.72, d = 0.6, wallH = 0.38;
  b.box(w, wallH, d, c.wall, 0, 0, 0, {}, 'rough');
  b.box(w + 0.04, 0.06, d + 0.04, shade(c.wall, 0.92), 0, wallH, 0, {}, 'rough');
  for (let k = -2; k <= 2; k++) b.cyl(0.018, 0.018, 0.1, WOOD_D, k * 0.14, wallH - 0.08, d / 2 + 0.03, { rx: Math.PI / 2 });
  door(b, 0.14, d / 2 + 0.01, 0, '#5a3a22', 0.27, 0.15);
  windowPane(b, -0.16, 0.2, d / 2 + 0.01, 0, c.trim, 0.11);
  windowPane(b, w / 2 + 0.01, 0.2, 0, Math.PI / 2, c.trim, 0.11);
  let top = wallH + 0.06;
  if (level >= 2) {
    b.box(w * 0.55, 0.3, d * 0.6, c.wall, -0.12, top, -0.08, {}, 'rough');
    windowPane(b, -0.12, top + 0.13, -0.08 + d * 0.3 + 0.01, 0, c.trim, 0.1);
    b.box(w * 0.57, 0.05, d * 0.62, shade(c.wall, 0.92), -0.12, top + 0.3, -0.08, {}, 'rough');
  }
  if (level >= 3) {
    b.box(0.3, 0.02, 0.3, c.roof, 0.18, top + 0.32, 0.1, {}, 'smooth');
    for (const [x, z] of [[0.05, -0.02], [0.31, -0.02], [0.05, 0.22], [0.31, 0.22]]) b.cyl(0.012, 0.012, 0.32, WOOD_D, x, top, z);
  }
  b.cyl(0.06, 0.05, 0.12, c.roof, w / 2 + 0.08, 0, 0.2);
  b.light(0.14, 0.3, d / 2 + 0.32, '#ffb05a');
}

function houseTown(b, c, level) {
  const w = 0.75, d = 0.75, h = 0.9 + level * 0.36;
  b.box(w, h, d, c.wall, 0, 0, 0, {}, 'win');
  b.box(w + 0.05, 0.06, d + 0.05, c.trim, 0, h, 0);
  b.box(w + 0.02, 0.1, d + 0.02, c.wall, 0, h + 0.06, 0);
  b.box(0.2, 0.14, 0.16, '#b9bcc4', 0.12, h + 0.06, -0.1, {}, 'smooth');
  b.glowBox(0.2, 0.26, 0.04, '#ffd9a0', 4, 0, 0.0, d / 2 + 0.01, {}, '#2b3346');
  b.box(0.34, 0.03, 0.14, c.roof, 0, 0.3, d / 2 + 0.07, { rx: 0.3 });
  b.light(0, 0.3, d / 2 + 0.3, '#ffd28a');
}

function houseMushroom(b, c, level) {
  const r = 0.26 + level * 0.03, h = 0.36 + level * 0.1;
  b.cyl(r * 0.9, r, h, c.wall, 0, 0, 0, {}, 'smooth', 10);
  b.dome(r + 0.2, c.roof, 0, h - 0.04, 0, { sy: 0.7 }, 'smooth', 12);
  const rr = rng(level * 13);
  for (let k = 0; k < 7; k++) {
    const a = rr() * Math.PI * 2, el = 0.25 + rr() * 0.9;
    b.ball(0.035, '#fff7ee', Math.cos(a) * Math.cos(el) * (r + 0.2), h - 0.04 + Math.sin(el) * (r + 0.2) * 0.7, Math.sin(a) * Math.cos(el) * (r + 0.2), {}, 'smooth', 0);
  }
  b.box(0.12, 0.2, 0.04, c.trim, 0, 0, r - 0.01);
  b.glowBall(0.05, '#9dfcff', 5, r * 0.75, 0.24, r * 0.55, '#6a5aa0');
  b.glowBall(0.05, '#ff9de3', 5, -r * 0.75, 0.22, r * 0.55, '#6a5aa0');
  b.light(0, 0.3, r + 0.3, '#c9a0ff');
}

const HOUSE = { desa: houseCottage, hutan: houseCabin, pantai: houseStilt, gunung: houseChalet, gurun: houseAdobe, kota: houseTown, fantasi: houseMushroom };

// ---------------------------------------------------------------- trees (shared by nodes and decorations)

export function treeParts(b, kind, rand, s = 1, x = 0, z = 0) {
  if (kind === 'pine') {
    const leafA = '#2f6a46', leafB = '#3d8150';
    b.cyl(0.05 * s, 0.07 * s, 0.4 * s, '#6a4630', x, 0, z);
    for (let k = 0; k < 3; k++) b.cone((0.42 - k * 0.1) * s, (0.5 - k * 0.06) * s, k % 2 ? leafB : leafA, x, (0.3 + k * 0.3) * s, z, { ry: rand() }, 'leaf', 7);
  } else if (kind === 'palm') {
    const segs = 5;
    for (let k = 0; k < segs; k++) b.cyl(0.045 * s, 0.055 * s, 0.2 * s, k % 2 ? '#a77c52' : '#8a6040', x + k * 0.03 * s, k * 0.19 * s, z);
    const tx = x + segs * 0.03 * s, ty = segs * 0.19 * s;
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + rand() * 0.3;
      const g = new THREE.BoxGeometry(0.5 * s, 0.02 * s, 0.12 * s);
      g.translate(0.25 * s, 0, 0);
      b.add('leaf', g, k % 2 ? '#4f9a3c' : '#3f8a35', { x: tx, y: ty, z, ry: a, rz: -0.45 });
    }
    b.ball(0.05 * s, '#6b4a2b', tx + 0.04, ty - 0.05, z + 0.03, {}, 'solid', 0);
  } else if (kind === 'cactus') {
    b.cyl(0.08 * s, 0.09 * s, 0.6 * s, '#5f9a4c', x, 0, z, {}, 'leaf', 7);
    b.cyl(0.05 * s, 0.05 * s, 0.22 * s, '#5f9a4c', x + 0.12 * s, 0.22 * s, z, {}, 'leaf', 6);
    b.cyl(0.05 * s, 0.05 * s, 0.12 * s, '#5f9a4c', x + 0.08 * s, 0.2 * s, z, { rz: Math.PI / 2 }, 'leaf', 6);
    b.cyl(0.045 * s, 0.045 * s, 0.18 * s, '#68a756', x - 0.11 * s, 0.3 * s, z, {}, 'leaf', 6);
    b.ball(0.035 * s, '#ff8fb1', x, 0.62 * s, z, {}, 'leaf', 0);
  } else if (kind === 'mushroom') {
    b.cyl(0.07 * s, 0.09 * s, 0.42 * s, '#f1e6d2', x, 0, z, {}, 'smooth', 8);
    b.dome(0.3 * s, rand() < 0.5 ? '#e0524a' : '#b56cff', x, 0.4 * s, z, { sy: 0.6 }, 'smooth', 10);
    b.ball(0.04 * s, '#fff7ee', x + 0.12 * s, 0.52 * s, z + 0.08 * s, {}, 'smooth', 0);
    b.ball(0.035 * s, '#fff7ee', x - 0.1 * s, 0.55 * s, z - 0.06 * s, {}, 'smooth', 0);
  } else if (kind === 'crystaltree') {
    b.cyl(0.05 * s, 0.07 * s, 0.45 * s, '#7a5aa0', x, 0, z);
    for (let k = 0; k < 4; k++) b.ball((0.22 - k * 0.03) * s, k % 2 ? '#c9a0ff' : '#9a7bff', x + (rand() - 0.5) * 0.2 * s, (0.5 + k * 0.12) * s, z + (rand() - 0.5) * 0.2 * s, {}, 'leaf', 0);
  } else {
    // round deciduous tree
    b.cyl(0.05 * s, 0.07 * s, 0.45 * s, '#6a4630', x, 0, z);
    const leaf = [LEAF, '#5a9e4b', LEAF2][Math.floor(rand() * 3)];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2 + rand();
      b.ball((0.2 + rand() * 0.08) * s, leaf, x + Math.cos(a) * 0.1 * s, (0.55 + rand() * 0.15) * s, z + Math.sin(a) * 0.1 * s, {}, 'leaf', 1);
    }
  }
}

// ---------------------------------------------------------------- other buildings

function balai(b, c, level, biome) {
  b.box(1.8, 0.08, 1.8, c.stone, 0, 0, 0, {}, 'rough');
  b.box(1.5, 0.06, 1.2, shade(c.stone, 1.1), 0, 0.08, 0.1, {}, 'rough');
  if (biome === 'kota') {
    b.box(1.25, 0.9, 0.9, c.wall, 0, 0.14, -0.05, {}, 'win');
    b.box(1.35, 0.08, 1.0, c.trim, 0, 1.04, -0.05);
    for (let k = -2; k <= 2; k++) b.cyl(0.04, 0.04, 0.5, '#efe6d6', k * 0.24, 0.14, 0.5);
    b.box(1.3, 0.06, 0.2, '#efe6d6', 0, 0.64, 0.5);
    b.prism(1.3, 0.24, 0.16, '#efe6d6', 0, 0.7, 0.5);
  } else {
    const wallH = 0.55;
    b.box(1.3, wallH, 0.9, c.wall, 0, 0.14, -0.05);
    b.gable(1.3, 0.9, 0.14 + wallH, c.wall, c.roof, { pitch: 0.6, over: 0.1, z: -0.05 });
    for (let k = -1; k <= 1; k++) windowPane(b, k * 0.4, 0.38, 0.41, 0, c.trim, 0.16);
    b.box(0.22, 0.34, 0.04, c.trim, 0.0, 0.14, 0.41);
    // bell tower
    b.box(0.26, 0.4, 0.26, c.wall, 0, 0.9, -0.05);
    b.hip(0.36, 0.3, c.roof, 0, 1.3, -0.05);
  }
  b.cyl(0.015, 0.015, 0.9, DARK, 0.75, 0.08, 0.7);
  const flag = new THREE.Group();
  flag.add(partMesh(new THREE.BoxGeometry(0.22, 0.12, 0.01).translate(0.11, 0.06, 0), '#e94f4f', mats.smooth()));
  flag.position.set(0.755, 0.8, 0.7);
  flag.userData.flag = 1;
  b.part(flag);
  b.glowBox(0.1, 0.12, 0.1, '#ffc36b', 6, -0.75, 0.6, 0.7);
  b.cyl(0.03, 0.04, 0.6, DARK, -0.75, 0, 0.7);
  b.light(-0.75, 0.7, 0.7);
  b.light(0, 0.4, 0.75);
}

function vila(b, c, level) {
  b.box(1.85, 0.04, 1.85, '#6eb156', 0, 0, 0, {}, 'leaf');
  const h = 0.45 + (level - 1) * 0.2;
  b.box(1.1, h, 0.6, c.wall, -0.2, 0.04, -0.35);
  b.gable(1.1, 0.6, 0.04 + h, c.wall, c.roof, { x: -0.2, z: -0.35 });
  b.box(0.55, h, 0.8, c.wall, 0.45, 0.04, 0.05);
  b.gable(0.8, 0.55, 0.04 + h, c.wall, c.roof, { x: 0.45, z: 0.05, ry: Math.PI / 2 });
  for (const x of [-0.5, -0.15]) windowPane(b, x, 0.28, -0.04, 0, c.trim, 0.15);
  windowPane(b, 0.73, 0.28, 0.1, Math.PI / 2, c.trim, 0.15);
  door(b, 0.3, 0.46, 0, c.trim, 0.32);
  // pool + hedge
  b.box(0.55, 0.05, 0.45, '#4ab0d8', -0.45, 0.02, 0.45, {}, 'smooth');
  for (let k = 0; k < 7; k++) b.box(0.22, 0.12, 0.12, LEAF2, -0.8 + k * 0.27, 0.02, 0.86, {}, 'leaf');
  b.light(0.3, 0.35, 0.75);
  b.light(-0.4, 0.35, 0.1);
}

function apartemen(b, c, level) {
  const h = 1.6 + level * 0.6;
  b.box(0.75, h, 0.75, c.wall, 0, 0, 0, {}, 'win');
  b.box(0.8, 0.06, 0.8, c.trim, 0, h, 0);
  b.cyl(0.1, 0.1, 0.18, '#a8714a', -0.15, h + 0.06, -0.15, {}, 'rough');
  b.cone(0.12, 0.06, '#7a5236', -0.15, h + 0.24, -0.15);
  b.glowBox(0.22, 0.28, 0.04, '#ffe0a8', 4, 0, 0, 0.39, {}, '#2b3346');
  b.light(0, 0.3, 0.6, '#ffd28a');
}

function ladang(b, c, level, biome) {
  const soil = biome === 'gurun' ? '#b88a56' : biome === 'gunung' ? '#7e6a5a' : '#7a5236';
  b.box(1.8, 0.05, 1.8, soil, 0, 0, 0, {}, 'rough');
  const crop = level >= 3 ? '#e2b33c' : level === 2 ? '#c8c24a' : '#7fb84e';
  const rows = 6;
  for (let r = 0; r < rows; r++) {
    b.box(1.5, 0.04, 0.12, shade(soil, 0.8), 0.1, 0.05, -0.65 + r * 0.26, {}, 'rough');
    for (let k = 0; k < 8; k++) {
      const g = new THREE.ConeGeometry(0.06, 0.2, 4);
      g.translate(0, 0.1, 0);
      b.add('crop', g, k % 2 ? crop : shade(crop, 0.9), { x: -0.55 + k * 0.19, y: 0.08, z: -0.65 + r * 0.26 });
    }
  }
  // shed + a bird-scaring pole with a red flag and shiny tins (no figure)
  b.box(0.32, 0.26, 0.3, WOOD, -0.72, 0.05, 0.7);
  b.prism(0.32, 0.3, 0.14, c.roof, -0.72, 0.31, 0.7);
  b.cyl(0.015, 0.015, 0.5, WOOD_D, 0.75, 0.05, 0.75);
  b.box(0.26, 0.03, 0.03, WOOD_D, 0.75, 0.32, 0.75);
  b.box(0.14, 0.09, 0.01, '#c94a3d', 0.83, 0.47, 0.75);
  for (const sx of [-1, 1]) b.cyl(0.02, 0.02, 0.05, '#c8ccd4', 0.75 + sx * 0.11, 0.25, 0.75, {}, 'smooth', 6);
}

function penebang(b, c, level) {
  b.box(0.85, 0.04, 0.85, '#8a6a4a', 0, 0, 0, {}, 'rough');
  b.box(0.48, 0.32, 0.4, c.wall === STYLE.desa.wall ? WOOD : c.wall, -0.12, 0.04, -0.14, {}, 'rough');
  b.prism(0.5, 0.42, 0.16, c.roof, -0.12, 0.36, -0.14);
  door(b, -0.12, 0.07, 0, WOOD_D, 0.24);
  for (let k = 0; k < 3 + level; k++) b.cyl(0.05, 0.05, 0.36, k % 2 ? '#a77c52' : '#8a6040', 0.25, 0.09 + (k % 3) * 0.09, -0.05 + Math.floor(k / 3) * 0.1, { rx: Math.PI / 2 });
  b.cyl(0.08, 0.09, 0.1, '#8a6040', 0.15, 0.04, 0.3);
  b.box(0.02, 0.14, 0.02, WOOD_D, 0.15, 0.14, 0.3, { rz: 0.4 });
  b.light(0, 0.3, 0.35);
}

function tambang(b, c, level) {
  b.box(0.85, 0.04, 0.85, '#8d909b', 0, 0, 0, {}, 'rough');
  const rr = rng(7);
  for (let k = 0; k < 5 + level; k++) {
    const g = new THREE.IcosahedronGeometry(0.12 + rr() * 0.1, 0);
    jitter(g, 0.05, k);
    g.computeVertexNormals();
    b.add('rough', g, k % 2 ? '#8d909b' : '#a3a6b0', { x: -0.25 + rr() * 0.5, y: 0.08 + rr() * 0.12, z: -0.3 + rr() * 0.25 });
  }
  b.box(0.3, 0.3, 0.06, '#1f2230', 0, 0.04, -0.12);
  for (const x of [-0.17, 0.17]) b.box(0.05, 0.36, 0.06, WOOD_D, x, 0.04, -0.08);
  b.box(0.42, 0.06, 0.07, WOOD_D, 0, 0.38, -0.08);
  b.box(0.22, 0.1, 0.14, '#6a6e78', 0.2, 0.08, 0.25);
  b.box(0.18, 0.06, 0.1, '#a3a6b0', 0.2, 0.18, 0.25, {}, 'rough');
  b.glowBox(0.06, 0.08, 0.06, '#ffc36b', 5, -0.2, 0.32, -0.04);
  b.light(-0.2, 0.36, 0.1);
}

function nelayan(b, c) {
  // hut on land, pier toward +z (rotated to face the water when placed)
  b.box(0.42, 0.28, 0.36, c.wall === STYLE.kota.wall ? WOOD : c.wall, -0.15, 0.03, -0.18);
  b.prism(0.46, 0.4, 0.16, c.roof, -0.15, 0.31, -0.18);
  b.box(0.36, 0.04, 1.2, WOOD, 0.15, 0.02, 0.35);
  for (const z of [0.4, 0.8]) for (const x of [0.0, 0.3]) b.cyl(0.025, 0.025, 0.6, WOOD_D, x, -0.55, z);
  b.box(0.12, 0.1, 0.12, '#a8794c', 0.08, 0.06, 0.1);
  b.cyl(0.05, 0.05, 0.12, '#8a5a38', 0.25, 0.06, 0.2);
  b.cyl(0.012, 0.012, 0.45, WOOD_D, 0.28, 0.06, 0.85, { rx: -0.5 });
  b.glowBox(0.07, 0.09, 0.07, '#ffc36b', 5, 0.28, 0.3, 0.92);
  b.light(0.25, 0.4, 0.9);
}

function bijih(b, c, level) {
  b.box(0.9, 0.04, 0.9, '#6a6e78', 0, 0, 0, {}, 'rough');
  const g = new THREE.IcosahedronGeometry(0.45, 1);
  jitter(g, 0.08, 3);
  g.scale(1, 0.6, 1);
  g.computeVertexNormals();
  b.add('rough', g, '#7d808b', { x: -0.1, y: 0.04, z: -0.15 });
  b.box(0.24, 0.26, 0.2, '#1f2230', 0.0, 0.04, 0.12);
  for (const x of [-0.14, 0.14]) b.box(0.05, 0.3, 0.05, WOOD_D, x, 0.04, 0.22);
  b.box(0.34, 0.05, 0.06, WOOD_D, 0, 0.32, 0.22);
  for (const x of [-0.06, 0.06]) b.box(0.02, 0.02, 0.5, '#5a5e68', x, 0.05, 0.42);
  b.box(0.18, 0.1, 0.14, '#5a5e68', 0, 0.08, 0.36);
  b.ball(0.06, '#c97a4a', 0.02, 0.2, 0.36, {}, 'rough', 0);
  b.glowBox(0.05, 0.07, 0.05, '#ffc36b', 5, 0.2, 0.3, 0.24);
  b.light(0.2, 0.32, 0.4);
  if (level >= 2) b.cyl(0.06, 0.06, 0.4, '#5a5e68', 0.3, 0.04, -0.3);
}

function pasir(b, c, level) {
  b.box(0.85, 0.04, 0.85, '#d8bf8a', 0, 0, 0, {}, 'rough');
  b.dome(0.35, '#e8d3a0', -0.12, 0.04, -0.12, { sy: 0.55 }, 'rough');
  for (const [x, z] of [[0.15, 0.1], [0.4, 0.1], [0.15, 0.35], [0.4, 0.35]]) b.box(0.03, 0.28, 0.03, WOOD_D, x, 0.04, z);
  b.box(0.3, 0.03, 0.3, '#c9b48a', 0.275, 0.28, 0.225, {}, 'rough');
  b.cyl(0.05, 0.04, 0.08, '#4a7ab0', -0.3, 0.04, 0.3);
  b.cyl(0.05, 0.04, 0.08, '#c94a3d', -0.18, 0.04, 0.35);
  if (level >= 2) b.cyl(0.01, 0.01, 0.4, WOOD_D, 0.38, 0.04, -0.3), b.box(0.16, 0.1, 0.01, c.roof, 0.46, 0.34, -0.3);
}

function kristal(b, c, level) {
  b.cyl(0.32, 0.36, 0.08, '#8a7fc0', 0, 0, 0, {}, 'rough', 8);
  b.cyl(0.14, 0.2, 0.9 + level * 0.2, '#6a5aa0', 0, 0.08, 0, {}, 'solid', 8);
  const top = 0.98 + level * 0.2;
  b.cyl(0.24, 0.14, 0.08, '#7b3dff', 0, top, 0, {}, 'solid', 8);
  const g = new THREE.OctahedronGeometry(0.16, 0);
  g.scale(0.8, 1.5, 0.8);
  const gem = new THREE.Mesh(g, mats.glow('#7df9ff', 7, '#4a9ad0', true));
  gem.position.set(0, top + 0.32, 0);
  gem.userData.float = 1;
  b.part(gem);
  for (let k = 0; k < 3; k++) {
    const s = new THREE.OctahedronGeometry(0.07, 0);
    s.scale(0.7, 1.6, 0.7);
    const a = (k / 3) * Math.PI * 2;
    b.add('glow|#ff8af0|5|#a04a9a|1', s, '#ffffff', { x: Math.cos(a) * 0.3, y: 0.12, z: Math.sin(a) * 0.3, rz: 0.3 });
  }
  b.light(0, top + 0.3, 0, '#8af4ff', 3);
}

function kincir(b, c) {
  b.cyl(0.18, 0.28, 1.0, c.wall, 0, 0, 0, {}, 'rough', 8);
  b.cone(0.24, 0.26, c.roof, 0, 1.0, 0, {}, 'rough', 8);
  door(b, 0, 0.27, 0, c.trim, 0.24, 0.12);
  windowPane(b, 0, 0.6, 0.22, 0, c.trim, 0.09);
  // blades: an animated part
  const bl = new Builder();
  bl.cyl(0.04, 0.04, 0.08, WOOD_D, 0, -0.04, 0, { rx: Math.PI / 2 });
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    const g = new THREE.BoxGeometry(0.1, 0.5, 0.015);
    g.translate(0.02, 0.3, 0);
    bl.add('solid', g, k % 2 ? '#efe6d6' : '#d8d0c0', { rz: a });
  }
  const blades = bl.build();
  blades.position.set(0, 0.88, 0.3);
  blades.userData.spin = 'z';
  b.part(blades);
}

function gudang(b, c, level) {
  const w = 0.8, d = 0.66, h = 0.42 + level * 0.06;
  b.box(w, h, d, c.wall === STYLE.desa.wall ? '#b8483a' : c.wall, 0, 0, 0);
  b.gable(d, w, h, c.wall === STYLE.desa.wall ? '#b8483a' : c.wall, c.roof === STYLE.desa.roof ? '#5b5f6b' : c.roof, { pitch: 0.55, ry: Math.PI / 2 });
  b.box(0.32, 0.34, 0.03, '#efe6d6', 0, 0, d / 2 + 0.01);
  b.box(0.26, 0.3, 0.035, '#8a3a30', 0, 0.02, d / 2 + 0.01);
  b.box(0.3, 0.02, 0.04, '#efe6d6', 0, 0.15, d / 2 + 0.02, { rz: 0.8 });
  for (let k = 0; k < level + 1; k++) b.box(0.14, 0.14, 0.14, '#a8794c', w / 2 + 0.05, k * 0.14 * 0.5, -0.2 + k * 0.17, { ry: k * 0.4 }, 'rough');
  b.light(0, 0.4, d / 2 + 0.3);
}

function bengkel(b, c, level) {
  b.box(0.7, 0.36, 0.55, c.wall, 0, 0, -0.1, {}, 'rough');
  b.box(0.78, 0.05, 0.66, c.roof, 0, 0.42, -0.08, { rx: -0.18 }, 'rough');
  b.box(0.3, 0.26, 0.03, '#1f2230', -0.12, 0.0, 0.18);
  b.glowBox(0.3, 0.2, 0.03, '#ff8a3d', 3, -0.12, 0.02, 0.185, {}, '#2a2230');
  windowPane(b, 0.2, 0.22, 0.18, 0, c.trim, 0.12);
  b.box(0.12, 0.5, 0.12, '#6a6e78', 0.24, 0.3, -0.25, {}, 'rough');
  b.smoke.push(new THREE.Vector3(0.24, 0.9, -0.25));
  b.box(0.12, 0.08, 0.08, '#3a3d48', 0.25, 0.08, 0.32);
  b.box(0.06, 0.08, 0.05, '#3a3d48', 0.25, 0.0, 0.32);
  b.light(-0.1, 0.3, 0.45, '#ff9a5a');
  if (level >= 2) b.box(0.18, 0.18, 0.18, '#a8794c', -0.35, 0.0, 0.3, {}, 'rough');
}

function pasar(b, c, level) {
  b.box(1.85, 0.04, 1.85, '#c9b48a', 0, 0, 0, {}, 'rough');
  const stalls = [[-0.45, -0.45, '#c94a3d'], [0.45, -0.45, '#2f6e5b'], [-0.45, 0.45, '#e2b33c'], [0.45, 0.45, '#3f6fb0']];
  stalls.slice(0, 2 + level).forEach(([x, z, col], si) => {
    b.box(0.6, 0.2, 0.32, WOOD, x, 0.04, z);
    for (const [px, pz] of [[-0.27, -0.14], [0.27, -0.14], [-0.27, 0.14], [0.27, 0.14]]) b.box(0.03, 0.45, 0.03, WOOD_D, x + px, 0.04, z + pz);
    const aw = new THREE.BoxGeometry(0.68, 0.04, 0.42, 6, 1, 1).toNonIndexed();
    const pos = aw.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const ca = new THREE.Color(col), cb = new THREE.Color('#efe7d6');
    for (let i = 0; i < pos.count; i += 3) {
      const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
      const s = Math.floor((cx + 1) / 0.113) % 2 ? ca : cb;
      for (let k = 0; k < 3; k++) cols.set([s.r, s.g, s.b], (i + k) * 3);
    }
    const g = clean(aw);
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    xf(g, { x, y: 0.5, z, rx: 0.15 });
    if (!b.parts.has('solid')) b.parts.set('solid', []);
    b.parts.get('solid').push(g);
    const goods = [['#e94f4f', '#ffb21f', '#7fc264'], ['#a8794c', '#8d909b', '#d8d0c0'], ['#ffd85c', '#ff8fb1', '#b58cff'], ['#86b8e8', '#e3c690', '#c97a4a']][si];
    goods.forEach((gc, k) => b.ball(0.05, gc, x - 0.15 + k * 0.15, 0.27, z, {}, 'smooth', 0));
  });
  b.glowBox(0.08, 0.1, 0.08, '#ffc36b', 5, 0, 0.62, 0);
  b.cyl(0.025, 0.03, 0.62, DARK, 0, 0.04, 0);
  b.light(0, 0.6, 0, '#ffc36b', 3);
}

function kedai(b, c, level) {
  b.box(0.72, 0.42, 0.5, c.wall, 0, 0, -0.15);
  b.gable(0.72, 0.5, 0.42, c.wall, c.roof, { z: -0.15 });
  b.glowBox(0.42, 0.18, 0.03, '#ffb05a', 5, 0.0, 0.14, 0.11);
  door(b, -0.24, 0.11, 0, c.trim, 0.28, 0.12);
  b.cyl(0.012, 0.012, 0.22, DARK, 0.38, 0.32, 0.12, { rz: Math.PI / 2 });
  b.box(0.02, 0.12, 0.16, '#e2b33c', 0.46, 0.2, 0.12, {}, 'smooth');
  for (const x of [-0.18, 0.2]) {
    b.cyl(0.1, 0.1, 0.03, WOOD, x, 0.14, 0.33);
    b.cyl(0.02, 0.02, 0.14, WOOD_D, x, 0, 0.33);
    b.cyl(0.012, 0.012, 0.4, DARK, x, 0.17, 0.33);
    b.cone(0.18, 0.08, x < 0 ? '#c94a3d' : '#2f6e5b', x, 0.5, 0.33, {}, 'smooth', 8);
  }
  b.glowBox(0.05, 0.05, 0.05, '#ffc36b', 6, 0.38, 0.4, 0.2);
  b.light(0, 0.3, 0.45, '#ffb05a', 2.6);
}

function toko(b, c, level, biome) {
  const h = 0.5 + level * 0.12;
  b.box(0.75, h, 0.62, c.wall, 0, 0, -0.06, {}, biome === 'kota' ? 'win' : 'solid');
  b.box(0.79, 0.06, 0.66, c.trim, 0, h, -0.06);
  b.glowBox(0.5, 0.22, 0.03, '#ffe0a8', 5, 0.06, 0.06, 0.26, {}, '#323a52');
  door(b, -0.27, 0.26, 0, c.trim, 0.28, 0.12);
  const aw = new THREE.BoxGeometry(0.7, 0.03, 0.2);
  b.add('solid', aw, c.roof, { x: 0, y: 0.36, z: 0.34, rx: 0.4 });
  b.box(0.36, 0.08, 0.02, '#2a2e3a', 0.06, h - 0.12, 0.26);
  b.glowBox(0.3, 0.05, 0.02, biome === 'kota' ? '#ff3d8b' : '#ffd23d', 6, 0.06, h - 0.105, 0.272, {}, '#2a2230');
  b.light(0.05, 0.25, 0.5, '#ffe0a8', 2.4);
}

function sumur(b, c) {
  b.cyl(0.24, 0.26, 0.04, shade(c.stone, 0.82), 0, 0, 0, {}, 'rough', 10);
  // hollow stone well curb so the water sits cleanly recessed inside with zero z-fighting
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    b.box(0.055, 0.18, 0.145, c.stone, Math.cos(a) * 0.205, 0.04, Math.sin(a) * 0.205, { ry: -a }, 'rough');
  }
  b.cyl(0.18, 0.18, 0.04, '#3f8fc2', 0, 0.135, 0, {}, 'smooth', 10);
  for (const x of [-0.21, 0.21]) b.box(0.035, 0.42, 0.035, WOOD_D, x, 0.12, 0);
  b.prism(0.5, 0.36, 0.14, c.roof, 0, 0.52, 0);
  b.cyl(0.015, 0.015, 0.42, WOOD, 0, 0.42, 0, { rz: Math.PI / 2 });
  b.cyl(0.04, 0.035, 0.07, '#8a5a38', 0.05, 0.29, 0);
}

function taman(b, c, level, biome) {
  const grassC = biome === 'fantasi' ? '#b48ae8' : biome === 'gurun' ? '#9cc46a' : '#7fc264';
  b.box(0.92, 0.04, 0.92, grassC, 0, 0, 0, {}, 'leaf');
  b.box(0.9, 0.025, 0.16, '#d4b383', 0, 0.04, 0, {}, 'rough');
  const rr = rng(5);
  treeParts(b, biome === 'pantai' || biome === 'gurun' ? 'palm' : biome === 'fantasi' ? 'crystaltree' : 'tree', rr, 0.75, -0.25, -0.25);
  for (let k = 0; k < 10; k++) b.ball(0.035, ['#ff8fb1', '#ffd85c', '#b58cff', '#f4f1ea', '#e94f4f'][k % 5], 0.1 + rr() * 0.3, 0.05, -0.38 + rr() * 0.25, {}, 'leaf', 0);
  b.box(0.36, 0.03, 0.1, WOOD, 0.15, 0.13, 0.28);
  b.box(0.36, 0.08, 0.02, WOOD, 0.15, 0.17, 0.33);
  for (const x of [0.0, 0.3]) b.box(0.02, 0.1, 0.08, DARK, x, 0.04, 0.28);
  b.box(0.1, 0.06, 0.1, '#8b8d96', -0.3, 0.04, 0.3, {}, 'rough');
}

function lampu(b, c, level, biome) {
  const col = biome === 'kota' ? '#ffe9c0' : biome === 'fantasi' ? '#b6f3ff' : '#ffc36b';
  b.cyl(0.05, 0.06, 0.05, DARK, 0, 0, 0);
  b.cyl(0.022, 0.032, 0.7, DARK, 0, 0.05, 0, {}, 'solid', 6);
  b.glowBox(0.11, 0.12, 0.11, col, 7, 0, 0.74, 0);
  b.cone(0.1, 0.075, DARK, 0, 0.86, 0, { ry: Math.PI / 4 }, 'solid', 4);
  b.light(0, 0.8, 0, col, 2.8);
}

function pohonHias(b, c, level, biome, rand) {
  const kind = { pantai: 'palm', gurun: 'palm', gunung: 'pine', hutan: 'pine', fantasi: 'crystaltree' }[biome] || 'tree';
  b.cyl(0.18, 0.2, 0.05, c.stone, 0, 0, 0, {}, 'rough', 8);
  treeParts(b, kind, rand, 1.05, 0, 0);
}

function bunga(b, c, level, biome) {
  b.box(0.8, 0.08, 0.5, WOOD, 0, 0, 0);
  b.box(0.72, 0.03, 0.42, '#5a3a22', 0, 0.06, 0, {}, 'rough');
  const cols = biome === 'fantasi' ? ['#7df9ff', '#ff8af0', '#c9a0ff'] : ['#ff8fb1', '#ffd85c', '#e94f4f', '#b58cff', '#f4f1ea'];
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 4; j++) {
      b.cyl(0.006, 0.006, 0.1, '#4d8f45', -0.3 + i * 0.12, 0.08, -0.15 + j * 0.1, {}, 'crop', 4);
      b.ball(0.03, cols[(i + j) % cols.length], -0.3 + i * 0.12, 0.18, -0.15 + j * 0.1, {}, 'crop', 0);
    }
}

function bangku(b, c, level, biome) {
  b.box(0.5, 0.03, 0.15, WOOD, 0, 0.14, 0);
  b.box(0.5, 0.1, 0.025, WOOD, 0, 0.19, -0.07);
  for (const x of [-0.2, 0.2]) b.box(0.03, 0.14, 0.13, DARK, x, 0, 0);
  if (biome !== 'kota') b.ball(0.12, LEAF2, 0.34, 0.08, -0.12, {}, 'leaf', 1);
  else b.cyl(0.07, 0.06, 0.22, '#2f6e5b', 0.33, 0, -0.05);
}

function airmancur(b, c, level) {
  const stoneL = shade(c.stone, 1.1), stoneD = shade(c.stone, 0.76);
  // stepped stone plinth and deep recessed basin floor (zero coplanar faces with water)
  b.cyl(0.45, 0.47, 0.04, stoneD, 0, 0, 0, {}, 'rough', 12);
  b.cyl(0.39, 0.39, 0.03, stoneD, 0, 0.04, 0, {}, 'rough', 12);
  // hollow 12-sided stone basin rim + coping cap
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    const cx = Math.cos(a) * 0.405, cz = Math.sin(a) * 0.405;
    b.box(0.065, 0.125, 0.228, c.stone, cx, 0.04, cz, { ry: -a }, 'rough');
    b.box(0.08, 0.025, 0.238, stoneL, cx, 0.165, cz, { ry: -a }, 'rough');
  }
  // lower basin water (top y = 0.135, well above floor 0.07 and below rim 0.19)
  b.cyl(0.37, 0.37, 0.065, '#4fc3e0', 0, 0.07, 0, {}, 'smooth', 12);
  // carved central pedestal
  b.cyl(0.11, 0.13, 0.07, stoneL, 0, 0.07, 0, {}, 'rough', 8);
  b.cyl(0.065, 0.085, 0.34, c.stone, 0, 0.14, 0, {}, 'rough', 8);
  b.cyl(0.11, 0.07, 0.05, stoneL, 0, 0.45, 0, {}, 'rough', 10);
  // upper stone bowl with raised stone lip and recessed upper water
  b.cyl(0.2, 0.11, 0.055, c.stone, 0, 0.49, 0, {}, 'rough', 10);
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    b.box(0.032, 0.04, 0.13, stoneL, Math.cos(a) * 0.185, 0.545, Math.sin(a) * 0.185, { ry: -a }, 'rough');
  }
  b.cyl(0.165, 0.165, 0.023, '#6fd8f0', 0, 0.545, 0, {}, 'smooth', 10);
  b.cyl(0.022, 0.04, 0.07, stoneL, 0, 0.545, 0, {}, 'rough', 8);
  // subtle underwater basin glow lights at night
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    b.glowBall(0.026, '#8ff4ff', 4.5, Math.cos(a) * 0.24, 0.118, Math.sin(a) * 0.24, '#3c8ea8');
  }
  b.light(0, 0.44, 0, '#9be8ff', 1.15);

  // animated central water plume: origin pinned at nozzle top so it grows upward without clipping into stone
  const plume = new THREE.Group();
  plume.position.set(0, 0.61, 0);
  const stemGeo = new THREE.CylinderGeometry(0.028, 0.016, 0.17, 6);
  stemGeo.translate(0, 0.085, 0);
  const stem = new THREE.Mesh(stemGeo, mats.water());
  stem.castShadow = false;
  stem.receiveShadow = true;
  const crownGeo = new THREE.IcosahedronGeometry(0.055, 1);
  crownGeo.scale(1, 0.65, 1);
  crownGeo.translate(0, 0.185, 0);
  const crown = new THREE.Mesh(crownGeo, mats.waterFoam());
  crown.castShadow = false;
  crown.receiveShadow = true;
  plume.add(stem, crown);
  plume.userData.bob = 1;
  b.part(plume);

  // four graceful falling streams from the upper bowl rim into the lower basin
  const arcs = new THREE.Group();
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    const arc = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.022, 0.43, 5), mats.water());
    arc.position.set(Math.cos(a) * 0.23, 0.345, Math.sin(a) * 0.23);
    arc.rotation.y = -a;
    arc.rotation.z = 0.23;
    arc.castShadow = false;
    arc.receiveShadow = true;
    arcs.add(arc);
  }
  arcs.userData.fountainArcs = 1;
  b.part(arcs);

  // translucent shader ripples strictly inside the lower basin (no hard outlines, smooth fade-out)
  const rippleGeo = new THREE.PlaneGeometry(0.7, 0.7);
  rippleGeo.rotateX(-Math.PI / 2);
  const ripple = new THREE.Mesh(rippleGeo, mats.fountainRipple());
  ripple.position.set(0, 0.146, 0);
  ripple.renderOrder = 3;
  ripple.castShadow = false;
  ripple.receiveShadow = false;
  ripple.userData.noMirror = true;
  b.part(ripple);
}

function monumen(b, c, level) {
  // a stone pillar crowned with a golden globe and its ring (no figures)
  b.box(0.6, 0.12, 0.6, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.4, 0.42, 0.4, shade(c.stone, 1.1), 0, 0.12, 0, {}, 'rough');
  b.box(0.46, 0.05, 0.46, c.stone, 0, 0.54, 0, {}, 'rough');
  const gold = '#e2b33c';
  b.cyl(0.05, 0.08, 0.12, gold, 0, 0.59, 0, {}, 'smooth', 8);
  b.ball(0.13, gold, 0, 0.84, 0, {}, 'smooth', 1);
  b.cyl(0.18, 0.18, 0.02, shade(gold, 0.85), 0, 0.83, 0, { rx: 0.45, rz: 0.3 }, 'smooth', 16);
  b.glowBox(0.03, 0.06, 0.03, '#ffe08a', 8, 0, 0.98, 0, {}, '#c8a040');
  b.light(0, 1.0, 0.3, '#ffe08a', 2);
}

function lumbung(b, c, level) {
  const red = '#b8483a';
  b.box(1.85, 0.04, 1.85, '#c9b48a', 0, 0, 0, {}, 'rough');
  b.box(1.1, 0.7, 0.9, red, -0.25, 0.04, -0.1);
  b.gable(0.9, 1.1, 0.74, red, '#5b5f6b', { pitch: 0.75, x: -0.25, z: -0.1, ry: Math.PI / 2 });
  b.box(0.42, 0.5, 0.03, '#efe6d6', -0.25, 0.04, 0.36);
  b.box(0.36, 0.46, 0.035, '#8a3a30', -0.25, 0.06, 0.36);
  for (const s of [0.8, -0.8]) b.box(0.5, 0.03, 0.04, '#efe6d6', -0.25, 0.28, 0.375, { rz: s });
  b.glowBox(0.18, 0.12, 0.03, '#ffc36b', 4, -0.25, 0.92, 0.36);
  b.cyl(0.24, 0.24, 1.1, '#d8d0c0', 0.6, 0.04, -0.4, {}, 'rough', 10);
  b.dome(0.25, '#8d919c', 0.6, 1.14, -0.4, {}, 'smooth', 10);
  for (let k = 0; k < 4; k++) b.cyl(0.12, 0.12, 0.2, '#e2c35a', 0.5 - k * 0.1, 0.04, 0.6, { rx: Math.PI / 2 }, 'rough', 8);
  b.light(-0.25, 0.4, 0.7);
}

function rumahPohon(b, c, level, biome, rand) {
  b.cyl(0.18, 0.28, 1.1, '#6a4630', 0, 0, 0, {}, 'rough', 8);
  for (let k = 0; k < 3; k++) b.cyl(0.05, 0.08, 0.3, '#6a4630', Math.cos(k * 2.1) * 0.25, 0, Math.sin(k * 2.1) * 0.25, { rz: Math.cos(k * 2.1) * 0.6, rx: -Math.sin(k * 2.1) * 0.6 });
  b.box(0.7, 0.05, 0.7, WOOD, 0, 0.9, 0);
  b.box(0.42, 0.3, 0.38, c.wall, 0.05, 0.95, 0.0, {}, 'rough');
  b.prism(0.46, 0.42, 0.18, c.roof, 0.05, 1.25, 0.0);
  windowPane(b, 0.05, 1.08, 0.2, 0, c.trim, 0.1);
  for (let k = 0; k < 6; k++) b.box(0.16, 0.02, 0.03, WOOD, 0.22, 0.12 + k * 0.14, 0.32);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    b.ball(0.32, k % 2 ? '#2f6a46' : '#3d8150', Math.cos(a) * 0.32, 1.45 + (k % 2) * 0.1, Math.sin(a) * 0.32, {}, 'leaf', 1);
  }
  b.ball(0.35, '#3d8150', 0, 1.7, 0, {}, 'leaf', 1);
  b.glowBox(0.05, 0.06, 0.05, '#ffc36b', 6, -0.3, 0.8, 0.3);
  b.light(0, 1.0, 0.4, '#ffc36b', 2.6);
}

function observatorium(b, c, level) {
  b.box(1.85, 0.06, 1.85, c.stone, 0, 0, 0, {}, 'rough');
  b.cyl(0.6, 0.65, 0.6, '#d8d0c0', 0, 0.06, 0, {}, 'rough', 14);
  b.dome(0.62, '#c9ced8', 0, 0.66, 0, {}, 'smooth', 14);
  b.box(0.18, 0.5, 0.06, '#1f2230', 0, 0.75, 0.55, { rx: -0.5 });
  const tel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.6, 8), mats.solid());
  paint(tel.geometry, '#5a5e68');
  tel.position.set(0, 1.1, 0.3);
  tel.rotation.x = 0.7;
  b.part(tel);
  b.box(0.3, 0.3, 0.04, '#5a3a22', 0, 0.06, 0.64);
  for (let k = 0; k < 3; k++) b.box(0.4, 0.06 - k * 0.02, 0.12, c.stone, 0, 0, 0.72 + k * 0.11, {}, 'rough');
  for (const a of [0.8, 2.2, 3.8, 5.2]) b.glowBox(0.1, 0.12, 0.03, '#ffc36b', 4, Math.cos(a) * 0.61, 0.35, Math.sin(a) * 0.61, { ry: -a + Math.PI / 2 });
  b.light(0, 0.4, 0.9);
}

function obelisk(b, c) {
  b.box(0.7, 0.1, 0.7, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.5, 0.1, 0.5, shade(c.stone, 0.9), 0, 0.1, 0, {}, 'rough');
  const g = new THREE.CylinderGeometry(0.1, 0.18, 1.8, 4);
  g.translate(0, 0.9, 0);
  const n = g.toNonIndexed();
  n.computeVertexNormals();
  b.add('rough', n, '#e0b27a', { y: 0.2, ry: Math.PI / 4 });
  const tip = new THREE.ConeGeometry(0.14, 0.24, 4);
  tip.translate(0, 0.12, 0);
  b.add('glow|#ffd23d|7|#e2b33c|0', tip, '#ffffff', { y: 2.0, ry: Math.PI / 4 });
  b.light(0, 2.0, 0, '#ffd23d', 3);
}

function menaraJam(b, c, level) {
  b.box(0.7, 0.1, 0.7, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.5, 2.0, 0.5, '#b0a89a', 0, 0.1, 0, {}, 'rough');
  b.box(0.56, 0.08, 0.56, c.trim, 0, 2.1, 0);
  b.box(0.48, 0.4, 0.48, '#b0a89a', 0, 2.18, 0, {}, 'rough');
  b.hip(0.6, 0.6, '#3f6e4f', 0, 2.58, 0, 'rough');
  for (const [x, z, ry] of [[0, 0.255, 0], [0.255, 0, Math.PI / 2]]) {
    const face = new THREE.CircleGeometry(0.16, 16);
    b.add('glow|#fff2c8|3|#efe6d6|0', face, '#ffffff', { x, y: 2.38, z, ry });
  }
  const hands = new THREE.Group();
  const mk = (len, w) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, 0.01), mats.solid());
    paint(m.geometry, '#1b1d24');
    m.geometry.translate(0, len / 2, 0);
    return m;
  };
  const hour = mk(0.09, 0.025), minute = mk(0.13, 0.016);
  hands.add(hour, minute);
  hands.position.set(0, 2.38, 0.265);
  hands.userData.clock = { hour, minute };
  b.part(hands);
  for (let k = 0; k < 4; k++) b.glowBox(0.08, 0.12, 0.03, '#ffd28a', 4, -0.12 + (k % 2) * 0.24, 0.5 + Math.floor(k / 2) * 0.6, 0.255);
  b.light(0, 2.4, 0.5, '#fff2c8', 2.5);
}

function pohonKehidupan(b, c, level, biome, rand) {
  b.box(1.85, 0.04, 1.85, '#b48ae8', 0, 0, 0, {}, 'leaf');
  b.cyl(0.25, 0.42, 1.4, '#7a5aa0', 0, 0, 0, {}, 'rough', 10);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    b.cyl(0.05, 0.12, 0.5, '#6a4a90', Math.cos(a) * 0.4, 0, Math.sin(a) * 0.4, { rz: Math.cos(a) * 0.9, rx: -Math.sin(a) * 0.9 });
  }
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    b.ball(0.45, k % 2 ? '#c9a0ff' : '#9a7bff', Math.cos(a) * 0.5, 1.5 + (k % 3) * 0.12, Math.sin(a) * 0.5, {}, 'leaf', 1);
  }
  b.ball(0.55, '#d8b8ff', 0, 1.9, 0, {}, 'leaf', 1);
  for (let k = 0; k < 9; k++) {
    const a = rand() * Math.PI * 2, r = 0.5 + rand() * 0.45;
    b.glowBall(0.06, k % 2 ? '#7df9ff' : '#ff8af0', 6, Math.cos(a) * r, 1.25 + rand() * 0.8, Math.sin(a) * r, '#8a6ac0', true);
  }
  b.light(0, 1.6, 0.6, '#c9a0ff', 3.5);
}

// ---------------------------------------------------------------- v1.1 buildings

/** A painted mesh for animated parts (not merged), using a shared material. */
function partMesh(geo, color, mat = mats.solid()) {
  const g = clean(geo);
  paint(g, color);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function peternakan(b, c, level, biome) {
  const ground = biome === 'gurun' ? '#d8b98a' : '#a88a5a';
  b.box(0.9, 0.035, 0.9, ground, 0, 0, 0, {}, 'rough');
  // the coop on stilts
  for (const [x, z] of [[-0.3, -0.32], [0.08, -0.32], [-0.3, -0.04], [0.08, -0.04]]) b.box(0.035, 0.14, 0.035, WOOD_D, x, 0.03, z);
  b.box(0.46, 0.26, 0.36, c.wall === STYLE.desa.wall ? '#c9533f' : c.wall, -0.11, 0.17, -0.18);
  b.prism(0.5, 0.42, 0.16, c.roof, -0.11, 0.43, -0.18);
  b.box(0.1, 0.12, 0.02, '#2a2230', -0.11, 0.2, 0.01);
  b.box(0.1, 0.02, 0.26, WOOD, -0.11, 0.1, 0.12, { rx: 0.5 });
  // nest box with straw and eggs
  b.box(0.22, 0.1, 0.16, WOOD, 0.26, 0.035, -0.26);
  b.box(0.2, 0.03, 0.14, '#e8cf6a', 0.26, 0.135, -0.26, {}, 'leaf');
  for (let k = 0; k < 2 + level; k++) b.ball(0.025, '#f8f1e2', 0.2 + k * 0.05, 0.16, -0.26, { sy: 1.25 }, 'smooth', 0);
  // trough and a low fence
  b.box(0.3, 0.06, 0.08, WOOD_D, 0.18, 0.035, 0.22);
  b.box(0.26, 0.02, 0.05, '#e8c860', 0.18, 0.085, 0.22, {}, 'rough');
  for (let k = -3; k <= 3; k++) {
    b.box(0.025, 0.12, 0.025, '#efe6d6', k * 0.14, 0.03, 0.42);
    b.box(0.025, 0.12, 0.025, '#efe6d6', 0.42, 0.03, k * 0.14);
  }
  b.box(0.86, 0.02, 0.02, '#efe6d6', 0, 0.11, 0.42);
  b.box(0.02, 0.02, 0.86, '#efe6d6', 0.42, 0.11, 0);
  b.light(0.1, 0.35, 0.3, '#ffcf8a', 1.6);
}

function kebun(b, c, level, biome, rand) {
  const grass = biome === 'fantasi' ? '#b48ae8' : '#79b65a';
  b.box(1.85, 0.04, 1.85, grass, 0, 0, 0, {}, 'leaf');
  const fruit = biome === 'fantasi' ? ['#7df9ff', '#ff8af0'] : biome === 'pantai' ? ['#ffb21f', '#7fb84e'] : ['#e94f4f', '#ffb21f'];
  const n = level >= 2 ? 3 : 2;
  const step = n === 3 ? 0.58 : 0.8;
  for (let a = 0; a < n; a++)
    for (let z = 0; z < n; z++) {
      const x = (a - (n - 1) / 2) * step + (rand() - 0.5) * 0.08, zz = (z - (n - 1) / 2) * step + (rand() - 0.5) * 0.08;
      b.cyl(0.035, 0.05, 0.3, '#7a5236', x, 0.04, zz, {}, 'rough', 6);
      const r = 0.2 + rand() * 0.05;
      b.ball(r, k2(rand), x, 0.42, zz, { sy: 0.85 }, 'leaf', 1);
      for (let f = 0; f < 4; f++) {
        const ang = rand() * Math.PI * 2;
        b.ball(0.035, fruit[f % 2], x + Math.cos(ang) * r * 0.85, 0.36 + rand() * 0.14, zz + Math.sin(ang) * r * 0.85, {}, 'smooth', 0);
      }
    }
  // baskets of picked fruit and a ladder
  for (const [x, z] of [[0.75, 0.78], [0.6, 0.82]]) {
    b.cyl(0.07, 0.06, 0.08, '#b08454', x, 0.04, z, {}, 'rough', 8);
    b.ball(0.05, fruit[0], x, 0.12, z, {}, 'smooth', 0);
  }
  b.box(0.05, 0.42, 0.02, WOOD, -0.78, 0.04, 0.78, { rz: 0.25 });
}
function k2(rand) {
  return rand() < 0.5 ? '#4d8f45' : '#5a9e4b';
}

function penggergajian(b, c, level) {
  b.box(0.9, 0.04, 0.9, '#8a6a4a', 0, 0, 0, {}, 'rough');
  // open shed: back wall, posts and a sloped roof
  b.box(0.7, 0.42, 0.06, c.wall === STYLE.desa.wall ? WOOD : c.wall, 0, 0.04, -0.33, {}, 'rough');
  for (const x of [-0.33, 0.33]) b.box(0.05, 0.46, 0.05, WOOD_D, x, 0.04, 0.12);
  b.box(0.8, 0.04, 0.6, c.roof, 0, 0.5, -0.1, { rx: 0.14 }, 'rough');
  // saw bench and the spinning blade
  b.box(0.5, 0.16, 0.16, WOOD_D, 0, 0.04, -0.05);
  b.cyl(0.04, 0.04, 0.46, '#a77c52', -0.05, 0.24, -0.05, { rz: Math.PI / 2 });
  const blade = partMesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 12), '#c8cdd6', mats.smooth());
  blade.rotation.x = Math.PI / 2;
  const hub = new THREE.Group();
  hub.add(blade);
  hub.position.set(0.12, 0.24, -0.05);
  hub.userData.spin = 'saw';
  b.part(hub);
  // log pile and planks
  for (let k = 0; k < 3 + level; k++) b.cyl(0.055, 0.055, 0.42, k % 2 ? '#a77c52' : '#8a6040', -0.26 + (k % 3) * 0.11, 0.09 + Math.floor(k / 3) * 0.1, 0.32, { rz: Math.PI / 2, ry: Math.PI / 2 });
  for (let k = 0; k < 3; k++) b.box(0.4, 0.025, 0.1, '#d8b080', 0.24, 0.04 + k * 0.03, 0.3, { ry: 0.1 * k });
  b.box(0.08, 0.3, 0.08, '#6a6e78', 0.28, 0.5, -0.3, {}, 'rough');
  b.smoke.push(new THREE.Vector3(0.28, 0.85, -0.3));
  b.light(0, 0.35, 0.3, '#ffcf8a', 1.8);
}

function tungku(b, c, level) {
  const brick = '#b8603f';
  b.box(0.9, 0.04, 0.9, '#8d7a6a', 0, 0, 0, {}, 'rough');
  b.dome(0.32, brick, -0.05, 0.04, -0.08, { sy: 1.15 }, 'rough', 10);
  b.cyl(0.33, 0.33, 0.08, shade(brick, 0.8), -0.05, 0.04, -0.08, {}, 'rough', 10);
  b.box(0.16, 0.14, 0.06, '#2a1a14', -0.05, 0.06, 0.22);
  b.glowBox(0.12, 0.1, 0.03, '#ff7a2a', 6, -0.05, 0.07, 0.25, {}, '#ff7a2a', true);
  b.cyl(0.06, 0.08, 0.55, shade(brick, 0.9), -0.05, 0.38, -0.15, {}, 'rough', 6);
  b.smoke.push(new THREE.Vector3(-0.05, 1.0, -0.15));
  // brick stacks and firewood
  for (let k = 0; k < 2 + level; k++) b.box(0.18, 0.08, 0.1, brick, 0.3, 0.04 + (k % 3) * 0.08, 0.25 - Math.floor(k / 3) * 0.14, {}, 'rough');
  for (let k = 0; k < 4; k++) b.cyl(0.03, 0.03, 0.28, '#8a6040', 0.3, 0.06 + (k % 2) * 0.06, -0.3 + Math.floor(k / 2) * 0.07, { rz: Math.PI / 2, ry: Math.PI / 2 });
  b.light(-0.05, 0.2, 0.4, '#ff8a3d', 2.4);
}

function kaca(b, c, level) {
  b.box(0.9, 0.04, 0.9, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.62, 0.42, 0.5, c.wall, -0.05, 0.04, -0.12, {}, 'rough');
  b.gable(0.62, 0.5, 0.46, c.wall, c.roof, { pitch: 0.5, x: -0.05, z: -0.12 });
  b.cone(0.14, 0.7, '#8a8d98', 0.18, 0.46, -0.2, {}, 'rough', 8);
  b.smoke.push(new THREE.Vector3(0.18, 1.2, -0.2));
  // the furnace mouth glows, glass cools on racks outside
  b.box(0.2, 0.18, 0.04, '#1f1a20', -0.18, 0.04, 0.14);
  b.glowBox(0.16, 0.14, 0.03, '#ffb04a', 7, -0.18, 0.05, 0.16, {}, '#ffb04a', true);
  windowPane(b, 0.15, 0.24, 0.14, 0, c.trim, 0.12);
  b.box(0.04, 0.3, 0.3, WOOD_D, 0.36, 0.04, 0.22);
  for (let k = 0; k < 2 + level; k++) b.box(0.02, 0.16, 0.12, k % 2 ? '#bfe9ff' : '#9fd8f0', 0.36 - 0.04, 0.12 + (k % 2) * 0.01, 0.12 + k * 0.08 - 0.08, {}, 'smooth');
  b.light(-0.18, 0.2, 0.4, '#ffb04a', 2.6);
}

function klinik(b, c, level) {
  b.box(0.9, 0.04, 0.9, '#c9ccd4', 0, 0, 0, {}, 'rough');
  const h = 0.5 + (level - 1) * 0.12;
  b.box(0.7, h, 0.56, '#f4f6fb', 0, 0.04, -0.08);
  b.box(0.76, 0.06, 0.62, '#c9d2dc', 0, 0.04 + h, -0.08);
  // red cross on the front and on the roof (split arms so no coplanar faces overlap)
  b.box(0.05, 0.16, 0.02, '#e0303a', 0, 0.04 + h * 0.72 - 0.055, 0.21, {}, 'smooth');
  b.box(0.055, 0.05, 0.02, '#e0303a', -0.0525, 0.04 + h * 0.72, 0.21, {}, 'smooth');
  b.box(0.055, 0.05, 0.02, '#e0303a', 0.0525, 0.04 + h * 0.72, 0.21, {}, 'smooth');
  b.box(0.07, 0.02, 0.22, '#e0303a', 0, 0.1 + h, -0.08, {}, 'smooth');
  b.box(0.075, 0.02, 0.07, '#e0303a', -0.0725, 0.1 + h, -0.08, {}, 'smooth');
  b.box(0.075, 0.02, 0.07, '#e0303a', 0.0725, 0.1 + h, -0.08, {}, 'smooth');
  door(b, 0.2, 0.21, 0, '#7fb8d8', 0.28, 0.16);
  windowPane(b, -0.2, 0.22, 0.21, 0, '#c9d2dc', 0.14);
  windowPane(b, 0.36, 0.22, -0.08, Math.PI / 2, '#c9d2dc', 0.14);
  b.box(0.16, 0.02, 0.2, '#c9d2dc', 0.2, 0.36, 0.3);
  b.glowBox(0.05, 0.05, 0.05, '#ff4a4a', 6, -0.33, 0.04 + h - 0.05, 0.21);
  b.light(0.2, 0.32, 0.45, '#e8f4ff', 2);
}

function sekolah(b, c, level) {
  b.box(1.85, 0.04, 1.85, '#c9b48a', 0, 0, 0, {}, 'rough');
  const h = 0.45 + (level - 1) * 0.15;
  b.box(1.4, h, 0.6, c.wall, -0.1, 0.04, -0.45);
  b.gable(1.4, 0.6, 0.04 + h, c.wall, c.roof, { x: -0.1, z: -0.45 });
  for (let k = 0; k < 4; k++) windowPane(b, -0.65 + k * 0.32, 0.26, -0.14, 0, c.trim, 0.14);
  door(b, 0.45, -0.14, 0, c.trim, 0.32, 0.18);
  // bell tower with a bell
  b.box(0.22, 0.32, 0.22, c.wall, -0.1, 0.04 + h + 0.2, -0.45);
  b.hip(0.32, 0.22, c.roof, -0.1, 0.36 + h + 0.2, -0.45);
  b.cone(0.06, 0.08, '#e2b33c', -0.1, 0.14 + h + 0.2, -0.33, {}, 'smooth', 8);
  // flagpole with an animated flag
  b.cyl(0.015, 0.015, 1.0, '#c8cdd6', 0.75, 0.04, 0.55);
  const flag = new THREE.Group();
  const cloth = partMesh(new THREE.BoxGeometry(0.24, 0.14, 0.01).translate(0.12, 0, 0), '#e94f4f', mats.smooth());
  flag.add(cloth);
  flag.position.set(0.765, 0.94, 0.55);
  flag.userData.flag = 1;
  b.part(flag);
  // a little sports yard
  b.box(0.7, 0.025, 0.5, '#d89a5a', -0.35, 0.04, 0.45, {}, 'rough');
  b.box(0.02, 0.3, 0.02, '#efe6d6', -0.68, 0.04, 0.45);
  b.box(0.12, 0.1, 0.02, '#efe6d6', -0.68, 0.32, 0.45);
  b.light(0.45, 0.35, 0.1);
}

function perpustakaan(b, c, level) {
  b.box(0.9, 0.06, 0.9, '#d8d0c0', 0, 0, 0, {}, 'rough');
  b.box(0.76, 0.06, 0.4, '#e8e0d0', 0, 0.06, 0.24, {}, 'rough');
  b.box(0.7, 0.48, 0.5, c.wall === STYLE.desa.wall ? '#e8dcc8' : c.wall, 0, 0.06, -0.12, {}, 'rough');
  for (let k = 0; k < 4; k++) b.cyl(0.035, 0.035, 0.42, '#f4f1ea', -0.27 + k * 0.18, 0.12, 0.19, {}, 'smooth', 8);
  b.box(0.78, 0.06, 0.24, '#f4f1ea', 0, 0.54, 0.16);
  b.prism(0.78, 0.24, 0.12, '#f4f1ea', 0, 0.6, 0.16);
  b.hip(0.62, 0.22, c.roof, 0, 0.54, -0.12);
  // book-lined windows glow warm in the evening
  for (const x of [-0.18, 0.18]) {
    b.box(0.16, 0.24, 0.02, '#3a2a20', x, 0.18, 0.135);
    b.glowBox(0.12, 0.2, 0.02, '#ffd28a', 3.5, x, 0.2, 0.14);
    for (let s = 0; s < 3; s++) b.box(0.13, 0.015, 0.025, ['#c94a3d', '#3f6fb0', '#e2b33c'][s], x, 0.24 + s * 0.06, 0.15);
  }
  b.light(0, 0.35, 0.5, '#ffd28a', 2);
}

function tamanBermain(b, c, level, biome) {
  const grass = biome === 'fantasi' ? '#b48ae8' : biome === 'gurun' ? '#d8bf8a' : '#7fc264';
  b.box(0.92, 0.04, 0.92, grass, 0, 0, 0, {}, 'leaf');
  b.box(0.46, 0.025, 0.3, '#e8d3a0', -0.18, 0.04, 0.22, {}, 'rough');
  // swing frame and two swinging seats
  for (const x of [-0.42, 0.06]) {
    b.box(0.03, 0.5, 0.03, '#d8323a', x, 0.04, 0.14, { rx: 0.2 });
    b.box(0.03, 0.5, 0.03, '#d8323a', x, 0.04, 0.32, { rx: -0.2 });
  }
  b.box(0.52, 0.03, 0.03, '#d8323a', -0.18, 0.52, 0.22);
  for (const [x, ph] of [[-0.3, 0], [-0.06, 1]]) {
    const sw = new THREE.Group();
    sw.add(partMesh(new THREE.BoxGeometry(0.008, 0.36, 0.008).translate(0, -0.18, -0.04), '#5a5e68'));
    sw.add(partMesh(new THREE.BoxGeometry(0.008, 0.36, 0.008).translate(0, -0.18, 0.04), '#5a5e68'));
    sw.add(partMesh(new THREE.BoxGeometry(0.1, 0.02, 0.1).translate(0, -0.37, 0), '#ffd23d'));
    sw.position.set(x, 0.52, 0.22);
    sw.rotation.y = Math.PI / 2;
    sw.userData.swing = 1 + ph;
    b.part(sw);
  }
  // slide
  b.box(0.16, 0.3, 0.16, '#3f6fb0', 0.28, 0.04, -0.28);
  b.box(0.14, 0.02, 0.5, '#ffd23d', 0.28, 0.2, -0.02, { rx: 0.62 });
  for (let k = 0; k < 4; k++) b.box(0.14, 0.015, 0.03, '#efe6d6', 0.28, 0.08 + k * 0.07, -0.38);
  // seesaw
  b.box(0.05, 0.07, 0.05, '#7a5236', -0.25, 0.04, -0.25);
  const ss = new THREE.Group();
  ss.add(partMesh(new THREE.BoxGeometry(0.5, 0.02, 0.06), '#7fb84e'));
  ss.position.set(-0.25, 0.12, -0.25);
  ss.userData.seesaw = 1;
  b.part(ss);
}

function panggung(b, c, level) {
  b.box(1.85, 0.04, 1.85, '#c9b48a', 0, 0, 0, {}, 'rough');
  b.cyl(0.62, 0.66, 0.14, c.stone, 0, 0.04, -0.15, {}, 'rough', 12);
  b.cyl(0.6, 0.6, 0.02, WOOD, 0, 0.18, -0.15, {}, 'solid', 12);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.26;
    b.cyl(0.025, 0.025, 0.62, '#efe6d6', Math.cos(a) * 0.55, 0.18, -0.15 + Math.sin(a) * 0.55, {}, 'smooth', 6);
  }
  b.cone(0.74, 0.32, c.roof, 0, 0.8, -0.15, {}, 'rough', 12);
  b.ball(0.05, '#e2b33c', 0, 1.12, -0.15, {}, 'smooth', 0);
  // a low tea table with a board game and cushions
  b.cyl(0.2, 0.2, 0.04, WOOD_D, 0, 0.26, -0.15, {}, 'solid', 10);
  b.cyl(0.04, 0.05, 0.08, WOOD_D, 0, 0.18, -0.15, {}, 'solid', 6);
  b.box(0.16, 0.012, 0.16, '#f4f1ea', 0, 0.3, -0.15, {}, 'smooth');
  for (let k = 0; k < 4; k++) b.box(0.04, 0.014, 0.04, '#1f2230', -0.04 + (k % 2) * 0.08, 0.305, -0.19 + Math.floor(k / 2) * 0.08, {}, 'smooth');
  b.ball(0.035, '#f4f1ea', 0.13, 0.32, -0.05, { sy: 0.8 }, 'smooth', 1);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.78;
    b.box(0.14, 0.04, 0.14, ['#e94f4f', '#86b8e8', '#7fe08a', '#ffd23d'][k], Math.cos(a) * 0.34, 0.2, -0.15 + Math.sin(a) * 0.34, {}, 'rough');
  }
  // string lights around the roof
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    b.glowBall(0.025, ['#ffd23d', '#ff8ad8', '#7fe08a', '#86b8e8'][k % 4], 6, Math.cos(a) * 0.66, 0.78, -0.15 + Math.sin(a) * 0.66);
  }
  // benches for the audience
  for (const x of [-0.45, 0.45]) b.box(0.5, 0.06, 0.12, WOOD, x, 0.1, 0.72), b.box(0.04, 0.1, 0.1, WOOD_D, x - 0.2, 0.04, 0.72), b.box(0.04, 0.1, 0.1, WOOD_D, x + 0.2, 0.04, 0.72);
  b.light(0, 0.6, -0.1, '#ffd8a8', 3);
}

function menaraAir(b, c, level) {
  b.box(0.8, 0.04, 0.8, c.stone, 0, 0, 0, {}, 'rough');
  const H = 1.2 + level * 0.15;
  for (const [x, z] of [[-0.24, -0.24], [0.24, -0.24], [-0.24, 0.24], [0.24, 0.24]]) b.box(0.05, H, 0.05, '#6a6e78', x, 0.04, z, { rx: z > 0 ? -0.06 : 0.06, rz: x > 0 ? 0.06 : -0.06 });
  for (const y of [0.4, 0.8]) {
    b.box(0.5, 0.025, 0.025, '#5a5e68', 0, y, 0.22);
    b.box(0.5, 0.025, 0.025, '#5a5e68', 0, y, -0.22);
    b.box(0.025, 0.025, 0.5, '#5a5e68', 0.22, y, 0);
    b.box(0.025, 0.025, 0.5, '#5a5e68', -0.22, y, 0);
  }
  b.cyl(0.34, 0.34, 0.4, c.wall === STYLE.desa.wall ? '#86b8e8' : c.wall, 0, H, 0, {}, 'solid', 12);
  b.cyl(0.35, 0.35, 0.04, '#5a5e68', 0, H + 0.13, 0, {}, 'solid', 12);
  b.cone(0.38, 0.22, c.roof, 0, H + 0.4, 0, {}, 'rough', 12);
  for (let k = 0; k < 8; k++) b.box(0.08, 0.012, 0.02, '#c8cdd6', 0.3, 0.1 + k * 0.14, 0.27);
  b.glowBox(0.04, 0.04, 0.04, '#ff4a4a', 7, 0, H + 0.6, 0, {}, '#a83a3a');
}

// ---------------------------------------------------------------- v1.2 buildings

function flagPart(color, x, y, z, w = 0.2, h = 0.11) {
  const flag = new THREE.Group();
  flag.add(partMesh(new THREE.BoxGeometry(w, h, 0.01).translate(w / 2, h / 2, 0), color, mats.smooth()));
  flag.position.set(x, y, z);
  flag.userData.flag = 1;
  return flag;
}

function pemadam(b, c, level) {
  const red = '#d8323a', redD = '#a82630';
  b.box(0.92, 0.04, 0.92, '#8d909b', 0, 0, 0, {}, 'rough');
  // the station: brick red with a wide garage door and a hose tower
  b.box(0.62, 0.44, 0.5, red, -0.06, 0.04, -0.14, {}, 'rough');
  b.box(0.66, 0.05, 0.54, '#efe6d6', -0.06, 0.48, -0.14);
  b.box(0.3, 0.3, 0.02, '#e8e4dc', -0.14, 0.04, 0.12);
  for (let k = 0; k < 4; k++) b.box(0.3, 0.012, 0.025, '#b8b2a6', -0.14, 0.08 + k * 0.07, 0.13);
  windowPane(b, 0.14, 0.26, 0.12, 0, '#efe6d6', 0.1);
  const H = 0.95 + (level - 1) * 0.12;
  b.box(0.2, H, 0.2, redD, 0.3, 0.04, -0.28, {}, 'rough');
  b.box(0.24, 0.04, 0.24, '#efe6d6', 0.3, 0.04 + H, -0.28);
  b.hip(0.24, 0.16, '#3a3e4a', 0.3, 0.08 + H, -0.28);
  // the alarm bell and a spinning beacon on the tower
  b.ball(0.045, '#ffd23d', 0.3, H - 0.12, -0.17, {}, 'smooth', 0);
  const beacon = new THREE.Group();
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.035, 0.035), mats.glow('#ff3a3a', 7, '#a83a3a', true));
  beacon.add(lamp);
  beacon.position.set(0.3, 0.3 + H, -0.28);
  beacon.userData.spin = 'y';
  b.part(beacon);
  // the little fire truck parked in front
  b.box(0.34, 0.1, 0.16, red, -0.14, 0.06, 0.3, {}, 'smooth');
  b.box(0.12, 0.08, 0.15, red, 0.02, 0.16, 0.3, {}, 'smooth');
  b.box(0.1, 0.05, 0.155, '#bfe9ff', 0.036, 0.18, 0.3, {}, 'smooth');
  b.box(0.22, 0.02, 0.04, '#c8cdd6', -0.18, 0.17, 0.3);
  for (const [x, z] of [[-0.24, 0.22], [-0.24, 0.38], [0.0, 0.22], [0.0, 0.38]]) b.cyl(0.035, 0.035, 0.03, '#1f2230', x, 0.04, z, { rx: Math.PI / 2 });
  b.glowBox(0.03, 0.03, 0.03, '#ff3a3a', 6, 0.05, 0.24, 0.3, {}, '#a83a3a');
  // hose reel and hydrant
  b.cyl(0.07, 0.07, 0.05, '#e8c860', 0.3, 0.1, 0.12, { rx: Math.PI / 2 });
  b.cyl(0.035, 0.04, 0.14, red, 0.38, 0.04, 0.36);
  b.ball(0.035, red, 0.38, 0.18, 0.36, {}, 'smooth', 0);
  b.light(-0.1, 0.38, 0.35, '#ffd8b0', 1.8);
}

function roti(b, c, level) {
  b.box(0.9, 0.04, 0.9, c.stone, 0, 0, 0, {}, 'rough');
  const wallH = 0.4 + (level - 1) * 0.12;
  b.box(0.66, wallH, 0.52, c.wall, 0, 0.04, -0.1);
  const top = b.gable(0.66, 0.52, 0.04 + wallH, c.wall, c.roof, { pitch: 0.55, z: -0.1 });
  // a striped awning over the shop window
  for (let k = 0; k < 6; k++) b.box(0.11, 0.015, 0.2, k % 2 ? '#fff6e8' : '#e8913a', -0.275 + k * 0.11, 0.33, 0.24, { rx: 0.35 });
  b.box(0.3, 0.16, 0.03, '#2a2230', -0.12, 0.13, 0.17);
  b.glowBox(0.28, 0.14, 0.02, '#ffc36b', 3.5, -0.12, 0.14, 0.18);
  for (let k = 0; k < 3; k++) b.ball(0.035, '#d8954a', -0.21 + k * 0.09, 0.18, 0.2, { sx: 1.6, sy: 0.8 }, 'smooth', 0);
  door(b, 0.2, 0.17, 0, c.trim, 0.28, 0.14);
  // brick oven chimney and a big bread sign
  b.box(0.14, 0.42, 0.14, '#b8603f', -0.2, top - 0.25, -0.2, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.2, top + 0.25, -0.2));
  b.box(0.02, 0.18, 0.02, WOOD_D, 0.34, 0.3, 0.19);
  const sign = new THREE.Group();
  sign.add(partMesh(new THREE.BoxGeometry(0.2, 0.1, 0.02).translate(0, -0.05, 0), '#efe6d6', mats.smooth()));
  sign.add(partMesh(new THREE.SphereGeometry(0.035, 6, 4).scale(1.8, 0.8, 0.6).translate(0, -0.05, 0.02), '#d8954a', mats.smooth()));
  sign.position.set(0.34, 0.46, 0.27);
  sign.userData.swing = 1;
  b.part(sign);
  // flour sacks and a bread cart
  for (let k = 0; k < 2 + (level - 1); k++) b.cyl(0.06, 0.07, 0.14, '#efe6d6', 0.32 - k * 0.12, 0.04, -0.34, {}, 'rough', 6);
  b.box(0.18, 0.08, 0.12, WOOD, -0.3, 0.07, 0.34);
  for (let k = 0; k < 3; k++) b.ball(0.03, '#e8a858', -0.36 + k * 0.06, 0.16, 0.34, { sx: 1.5 }, 'smooth', 0);
  b.cyl(0.04, 0.04, 0.02, '#3a3e4a', -0.3, 0.04, 0.27, { rx: Math.PI / 2 });
  b.light(0, 0.3, 0.4, '#ffcf8a', 2);
}

function lab(b, c, level) {
  b.box(0.92, 0.04, 0.92, '#c9ccd4', 0, 0, 0, {}, 'rough');
  const h = 0.48 + (level - 1) * 0.12;
  b.box(0.64, h, 0.5, '#e8ecf4', -0.04, 0.04, -0.1);
  b.box(0.68, 0.05, 0.54, '#7a8496', -0.04, 0.04 + h, -0.1);
  // long lab windows that glow cyan at night
  for (const x of [-0.24, 0.06]) {
    b.box(0.2, 0.14, 0.03, '#7a8496', x, 0.2, 0.15);
    b.glowBox(0.17, 0.11, 0.03, '#8af4ff', 4.5, x, 0.215, 0.16);
  }
  door(b, 0.21, 0.16, 0, '#5a6a8a', 0.28, 0.13);
  // observatory dome with a rotating satellite dish
  b.dome(0.2, '#c8cdd6', -0.18, 0.09 + h, -0.18, {}, 'smooth', 12);
  b.box(0.04, 0.18, 0.08, '#2a3247', -0.18, 0.12 + h, -0.01, { rx: -0.5 });
  const dish = new THREE.Group();
  dish.add(partMesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 6).translate(0, 0.08, 0), '#7a8496', mats.smooth()));
  const bowl = partMesh(new THREE.SphereGeometry(0.12, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2.6).scale(1, 0.45, 1), '#f4f6fb', mats.smooth());
  bowl.rotation.x = -1.0;
  bowl.position.set(0, 0.18, 0.02);
  dish.add(bowl);
  dish.position.set(0.18, 0.09 + h, -0.2);
  dish.userData.spin = 'y';
  b.part(dish);
  // bubbling flasks on the bench outside
  b.box(0.3, 0.12, 0.12, '#7a8496', 0.22, 0.04, 0.32);
  const cols = ['#7fe08a', '#ff8ad8', '#8af4ff'];
  for (let k = 0; k < 3; k++) {
    b.cyl(0.012, 0.03, 0.05, '#dff4ff', 0.12 + k * 0.1, 0.16, 0.32, {}, 'smooth', 6);
    b.glowBall(0.026, cols[k], 4, 0.12 + k * 0.1, 0.18, 0.32, '#5a6a8a', true);
  }
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 1), mats.glow('#8af4ff', 6, '#4a9ad0', true));
  orb.position.set(0.22, 0.33, 0.32);
  orb.userData.float = 1;
  b.part(orb);
  b.light(0.1, 0.3, 0.4, '#8af4ff', 2.2);
}

function pelabuhan(b, c, level) {
  // land side (-z): a warehouse and crates; the long pier runs out over the water (+z)
  b.box(1.9, 0.04, 0.9, c.stone, 0, 0, -0.5, {}, 'rough');
  b.box(0.9, 0.46, 0.56, c.wall === STYLE.desa.wall ? WOOD : c.wall, -0.42, 0.04, -0.58, {}, 'rough');
  b.gable(0.9, 0.56, 0.5, c.wall === STYLE.desa.wall ? WOOD : c.wall, c.roof, { pitch: 0.5, x: -0.42, z: -0.58 });
  b.box(0.3, 0.3, 0.02, '#2a2230', -0.42, 0.04, -0.29);
  windowPane(b, -0.72, 0.3, -0.29, 0, c.trim, 0.1);
  for (let k = 0; k < 3 + level; k++) b.box(0.16, 0.14, 0.16, k % 2 ? '#a8794c' : '#c9a070', 0.3 + (k % 3) * 0.18, 0.04 + Math.floor(k / 3) * 0.14, -0.62, { ry: (k % 2) * 0.3 }, 'rough');
  for (let k = 0; k < 2; k++) b.cyl(0.07, 0.07, 0.16, '#8a5a38', 0.82, 0.04, -0.3 - k * 0.16, {}, 'rough', 8);
  // the pier
  b.box(1.6, 0.05, 0.9, WOOD, 0, 0.02, 0.45);
  for (let k = 0; k < 8; k++) b.box(1.6, 0.006, 0.01, WOOD_D, 0, 0.072, 0.06 + k * 0.11);
  for (const x of [-0.75, -0.25, 0.25, 0.75]) for (const z of [0.15, 0.85]) b.cyl(0.035, 0.035, 0.7, WOOD_D, x, -0.6, z);
  for (const x of [-0.7, 0.7]) b.cyl(0.03, 0.04, 0.12, '#3a3e4a', x, 0.07, 0.86);
  // a little loading crane
  b.box(0.06, 0.7, 0.06, '#3a3e4a', 0.68, 0.07, 0.15);
  b.box(0.06, 0.04, 0.5, '#3a3e4a', 0.68, 0.74, 0.35);
  b.box(0.01, 0.3, 0.01, '#c8cdd6', 0.68, 0.45, 0.56);
  b.box(0.12, 0.08, 0.12, '#c9a070', 0.68, 0.38, 0.56, {}, 'rough');
  // the merchant ship moored alongside (animated: bobs, and sails off with every delivered order)
  const sb = new Builder();
  sb.box(1.0, 0.12, 0.3, '#7a4a2a', 0, 0, 0, {}, 'rough');
  sb.box(0.86, 0.06, 0.26, '#a8794c', 0, 0.12, 0);
  sb.box(0.22, 0.08, 0.28, '#a8794c', -0.38, 0.12, 0);
  sb.box(0.1, 0.06, 0.3, '#5a3a22', 0.52, 0.02, 0, {}, 'rough');
  sb.cyl(0.02, 0.02, 0.85, WOOD_D, 0.05, 0.12, 0);
  sb.box(0.02, 0.4, 0.34, '#f4efe2', 0.07, 0.36, 0, {}, 'smooth');
  sb.box(0.02, 0.22, 0.22, '#f4efe2', 0.07, 0.8, 0, {}, 'smooth');
  sb.box(0.14, 0.06, 0.01, '#e94f4f', 0.12, 0.92, 0, {}, 'smooth');
  for (let k = 0; k < 2; k++) sb.box(0.12, 0.1, 0.12, '#c9a070', -0.15 - k * 0.15, 0.18, 0, {}, 'rough');
  sb.glowBox(0.04, 0.05, 0.04, '#ffc36b', 5, -0.46, 0.22, 0);
  const ship = sb.build();
  ship.position.set(-0.1, -0.06, 1.12);
  ship.userData.ship = 1;
  b.part(ship);
  b.glowBox(0.06, 0.08, 0.06, '#ffc36b', 5, -0.7, 0.24, 0.86);
  b.light(-0.4, 0.4, 0.2, '#ffcf8a', 2.2);
  b.light(0.6, 0.3, 0.8, '#ffcf8a', 1.6);
}

function bank(b, c, level) {
  const marble = '#e8e4dc', marbleD = '#c8c2b6';
  b.box(0.92, 0.04, 0.92, marbleD, 0, 0, 0, {}, 'rough');
  // steps, columns, a pediment and a golden dome
  for (let k = 0; k < 3; k++) b.box(0.8 - k * 0.06, 0.035, 0.24 - k * 0.04, marble, 0, 0.04 + k * 0.035, 0.28 - k * 0.02);
  const h = 0.5 + (level - 1) * 0.1;
  b.box(0.7, h, 0.44, '#f0ece4', 0, 0.04, -0.12);
  for (let k = 0; k < 4; k++) b.cyl(0.035, 0.04, h - 0.04, marble, -0.27 + k * 0.18, 0.145, 0.15, {}, 'smooth', 8);
  b.box(0.76, 0.05, 0.12, marble, 0, 0.04 + h, 0.14);
  b.prism(0.78, 0.18, 0.12, marble, 0, 0.09 + h, 0.14);
  b.box(0.74, 0.06, 0.5, marbleD, 0, 0.04 + h, -0.12);
  b.dome(0.17, '#ffd23d', 0, 0.1 + h, -0.14, {}, 'smooth', 12);
  b.cyl(0.012, 0.012, 0.12, '#ffd23d', 0, 0.27 + h, -0.14);
  b.box(0.18, 0.28, 0.025, '#3a2a1a', 0, 0.145, 0.105);
  b.glowBox(0.1, 0.05, 0.02, '#ffd23d', 3, 0, 0.18 + h * 0.7, 0.21, {}, '#e2b33c', true);
  b.part(flagPart('#2f7a4c', 0.012, 0.36 + h, -0.14, 0.16, 0.09));
  // gold bars by the vault door and a lamp each side
  for (let k = 0; k < 2 + level; k++) b.box(0.08, 0.035, 0.04, '#ffd23d', 0.32, 0.04 + (k % 2) * 0.035, 0.36 - Math.floor(k / 2) * 0.05, {}, 'smooth');
  for (const x of [-0.38, 0.38]) {
    b.cyl(0.012, 0.012, 0.3, DARK, x, 0.04, 0.4);
    b.glowBall(0.03, '#ffd88a', 5, x, 0.36, 0.4);
  }
  b.light(0, 0.4, 0.45, '#ffe0a0', 2);
}

function museum(b, c, level) {
  const stone = '#ddd6c8', stoneD = '#b8b0a0';
  b.box(1.9, 0.04, 1.9, stoneD, 0, 0, 0, {}, 'rough');
  // a wide stair, a colonnade and a great hall behind it
  for (let k = 0; k < 4; k++) b.box(1.4 - k * 0.08, 0.035, 0.36 - k * 0.06, stone, 0, 0.04 + k * 0.035, 0.72 - k * 0.03);
  const h = 0.78 + (level - 1) * 0.12;
  b.box(1.5, h, 1.0, '#ece6da', 0, 0.04, -0.2);
  for (let k = 0; k < 6; k++) b.cyl(0.045, 0.05, h - 0.06, stone, -0.6 + k * 0.24, 0.18, 0.42, {}, 'smooth', 8);
  b.box(1.56, 0.07, 0.24, stone, 0, 0.04 + h + 0.0, 0.4);
  b.prism(1.58, 0.3, 0.2, stone, 0, 0.11 + h, 0.4);
  b.box(1.56, 0.07, 1.04, stoneD, 0, 0.04 + h, -0.2);
  b.box(0.9, 0.24, 0.6, '#ece6da', 0, 0.11 + h, -0.3);
  b.dome(0.36, '#5aa8a0', 0, 0.35 + h, -0.3, {}, 'smooth', 14);
  b.glowBox(0.04, 0.05, 0.04, '#ffd23d', 4, 0, 0.7 + h, -0.3, {}, '#e2b33c', true);
  // tall glowing windows behind the columns
  for (let k = 0; k < 4; k++) b.glowBox(0.12, h * 0.5, 0.02, '#ffd8a0', 3, -0.42 + k * 0.28, 0.2, 0.31);
  b.box(0.26, 0.4, 0.02, '#3a2a1a', 0, 0.18, 0.305);
  // banners on the facade and a dinosaur skeleton in the garden
  for (const [x, col] of [[-0.66, '#c94a3d'], [0.66, '#4a6ab0']]) {
    b.box(0.1, 0.36, 0.01, col, x, 0.3, 0.31, {}, 'smooth');
    b.box(0.1, 0.03, 0.012, '#ffd23d', x, 0.62, 0.312, {}, 'smooth');
  }
  const bone = '#f4efe2';
  b.box(0.5, 0.04, 0.04, bone, 0.55, 0.32, 0.86, { rz: 0.1 }, 'smooth');
  for (let k = 0; k < 5; k++) b.box(0.015, 0.1, 0.12, bone, 0.4 + k * 0.07, 0.26, 0.86, {}, 'smooth');
  b.box(0.12, 0.06, 0.06, bone, 0.82, 0.38, 0.86, {}, 'smooth');
  for (const x of [0.42, 0.68]) b.box(0.025, 0.28, 0.025, bone, x, 0.04, 0.86, {}, 'smooth');
  b.box(0.14, 0.04, 0.02, bone, 0.24, 0.3, 0.86, { rz: -0.4 }, 'smooth');
  b.box(0.36, 0.04, 0.2, stone, 0.55, 0.04, 0.86, {}, 'rough');
  b.part(flagPart('#ffd23d', 0.012, 0.95 + h, -0.3, 0.2, 0.1));
  b.cyl(0.01, 0.01, 0.25, DARK, 0, 0.7 + h, -0.3);
  b.light(0, 0.5, 0.9, '#ffe0a0', 2.6);
  b.light(-0.6, 0.4, 0.9, '#ffe0a0', 1.6);
}

// ---- v1.3 exploring and guarding
function scout(b, c) {
  // a tall wooden lookout on four legs with a ladder, a roofed platform and a pennant
  b.box(0.7, 0.04, 0.7, '#8a6a4a', 0, 0, 0, {}, 'rough');
  const H = 1.25;
  for (const [x, z] of [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]]) b.box(0.06, H, 0.06, WOOD_D, x, 0.04, z, { rx: z * 0.15, rz: -x * 0.15 });
  for (const y of [0.35, 0.75]) {
    b.box(0.46, 0.035, 0.035, WOOD, 0, y, 0.2);
    b.box(0.46, 0.035, 0.035, WOOD, 0, y, -0.2);
    b.box(0.035, 0.035, 0.46, WOOD, 0.2, y, 0);
    b.box(0.035, 0.035, 0.46, WOOD, -0.2, y, 0);
  }
  for (let k = 0; k < 6; k++) b.box(0.16, 0.025, 0.025, WOOD, 0, 0.12 + k * 0.19, 0.3);
  b.box(0.58, 0.05, 0.58, WOOD, 0, H, 0);
  for (const s of [-1, 1]) {
    b.box(0.58, 0.14, 0.03, WOOD_D, 0, H + 0.05, s * 0.28);
    b.box(0.03, 0.14, 0.58, WOOD_D, s * 0.28, H + 0.05, 0);
  }
  for (const [x, z] of [[-0.26, -0.26], [0.26, -0.26], [-0.26, 0.26], [0.26, 0.26]]) b.box(0.035, 0.32, 0.035, WOOD_D, x, H + 0.05, z);
  b.cone(0.48, 0.3, c.roof, 0, H + 0.37, 0, { ry: Math.PI / 4 }, 'rough', 4);
  b.box(0.02, 0.3, 0.02, '#5a5e68', 0, H + 0.6, 0);
  b.box(0.16, 0.08, 0.01, '#e94f4f', 0.08, H + 0.82, 0);
  b.glowBox(0.05, 0.07, 0.05, '#ffc36b', 5, 0.18, H + 0.12, 0.18, {}, '#c8a040');
  b.light(0.18, H + 0.2, 0.18, '#ffc36b', 1.4);
}

function guard(b, c) {
  // a small stone watch hut with a wooden fence, a lantern and a signal horn on a post
  b.box(0.9, 0.04, 0.9, '#8a7a62', 0, 0, 0, {}, 'rough');
  b.box(0.46, 0.42, 0.42, shade(c.stone, 1.05), -0.1, 0.04, -0.1, {}, 'rough');
  b.prism(0.5, 0.46, 0.22, c.roof, -0.1, 0.46, -0.1);
  b.box(0.14, 0.24, 0.02, '#4a3020', -0.1, 0.04, 0.115);
  b.glowBox(0.1, 0.08, 0.02, '#ffc36b', 4, 0.06, 0.26, 0.115, {}, '#3a3046');
  for (let k = 0; k < 6; k++) b.box(0.04, 0.2, 0.04, WOOD_D, -0.4 + k * 0.16, 0.04, 0.38);
  b.box(0.86, 0.03, 0.03, WOOD, 0, 0.18, 0.38);
  b.box(0.04, 0.6, 0.04, WOOD_D, 0.32, 0.04, -0.3);
  b.cyl(0.03, 0.07, 0.16, '#d8b060', 0.32, 0.62, -0.3, { rz: -1.2 }, 'smooth', 8);
  b.cyl(0.03, 0.03, 0.08, '#2c3140', 0.3, 0.32, 0.12, {}, 'smooth', 6);
  b.glowBox(0.06, 0.07, 0.06, '#ffe08a', 6, 0.3, 0.38, 0.12, {}, '#c8a040');
  b.light(0.3, 0.45, 0.2, '#ffd08a', 1.6);
}

// ---- v1.3 hazard defences
function seawall(b, c) {
  // a curved stone breakwater with a walkway, mooring posts and a small warning light
  b.box(0.96, 0.04, 0.96, '#c9b48a', 0, 0, 0, {}, 'rough');
  for (let k = 0; k < 5; k++) {
    const x = -0.4 + k * 0.2;
    b.box(0.2, 0.34 + (k % 2) * 0.03, 0.34, shade(c.stone, 0.9 + (k % 2) * 0.12), x, 0.04, -0.22, {}, 'rough');
  }
  b.box(0.96, 0.05, 0.4, shade(c.stone, 1.15), 0, 0.38, -0.22, {}, 'rough');
  for (let k = 0; k < 6; k++) b.box(0.14, 0.1, 0.14, shade(c.stone, 0.75), -0.4 + k * 0.16, 0.04, 0.14 + (k % 2) * 0.08, { ry: k * 0.7 }, 'rough');
  for (const x of [-0.36, 0.36]) b.cyl(0.035, 0.035, 0.16, WOOD_D, x, 0.43, -0.08, {}, 'solid', 6);
  b.cyl(0.03, 0.03, 0.34, '#e9e4da', 0.42, 0.43, -0.34, {}, 'smooth', 6);
  b.glowBox(0.07, 0.07, 0.07, '#ff6a4a', 6, 0.42, 0.78, -0.34, {}, '#c8402a');
  b.light(0.42, 0.85, -0.34, '#ff8a6a', 1.2);
}

function terracewall(b, c) {
  // three stepped dry-stone terraces with a few shrubs on top
  for (let k = 0; k < 3; k++) {
    const z = 0.3 - k * 0.3, h = 0.16 + k * 0.16;
    for (let n = 0; n < 4; n++) b.box(0.22, h, 0.26, shade(c.stone, 0.85 + ((n + k) % 3) * 0.1), -0.33 + n * 0.22, 0, z, {}, 'rough');
    b.box(0.9, 0.04, 0.26, '#6eb156', 0, h, z, {}, 'leaf');
  }
  for (const [x, z] of [[-0.25, -0.3], [0.2, 0.0], [0.3, -0.32]]) b.ball(0.09, LEAF, x, 0.52 - (z > -0.1 ? 0.16 : 0), z, {}, 'leaf', 0);
}

function windbreak(b, c) {
  // a reed fence in front of a row of date palms
  b.box(0.96, 0.04, 0.96, '#e2c48a', 0, 0, 0, {}, 'rough');
  for (let k = 0; k < 11; k++) b.box(0.05, 0.42 + (k % 3) * 0.04, 0.04, k % 2 ? '#c8a060' : '#b08850', -0.42 + k * 0.084, 0.04, 0.3, {}, 'rough');
  b.box(0.92, 0.03, 0.03, WOOD_D, 0, 0.3, 0.33);
  for (const x of [-0.3, 0.05, 0.36]) {
    b.cyl(0.04, 0.055, 0.7, '#8a6a46', x, 0.04, -0.15, { rz: x * 0.15 }, 'rough', 6);
    for (let a = 0; a < 5; a++) b.box(0.32, 0.02, 0.07, '#4f9a4a', x + Math.cos(a * 1.26) * 0.12, 0.74, -0.15 + Math.sin(a * 1.26) * 0.12, { ry: -a * 1.26, rz: -0.35 }, 'leaf');
  }
}

// ---------------------------------------------------------------- v1.4 Grand Architect buildings & decorations

// ---- Homes (+6)

function pondok(b, c, level) {
  // quaint garden cottage with stone base, stepped garden pavers, flower window box & porch lantern
  b.box(0.88, 0.035, 0.88, '#6eb156', 0, 0, 0, {}, 'leaf');
  for (let k = 0; k < 3; k++) b.box(0.14, 0.02, 0.1, c.stone, 0.12 + (k % 2 ? 0.03 : -0.02), 0.036, 0.25 + k * 0.11, {}, 'rough');
  const h = 0.36 + (level - 1) * 0.18;
  b.box(0.68, 0.08, 0.56, c.stone, 0, 0.035, -0.08, {}, 'rough');
  b.box(0.64, h, 0.52, c.wall, 0, 0.115, -0.08);
  const top = 0.115 + h;
  b.gable(0.64, 0.52, top, c.wall, c.roof, { pitch: 0.72, over: 0.1, z: -0.08 });
  door(b, 0.14, 0.19, 0, c.trim, 0.28, 0.15);
  windowPane(b, -0.15, 0.24, 0.19, 0, c.trim, 0.13);
  windowPane(b, 0.33, 0.24, -0.08, Math.PI / 2, c.trim, 0.12);
  // flower window box
  b.box(0.22, 0.05, 0.07, WOOD_D, -0.15, 0.15, 0.23);
  for (let k = 0; k < 3; k++) b.ball(0.035, ['#ff8fb1', '#ffd23d', '#ffffff'][k], -0.21 + k * 0.06, 0.22, 0.23, {}, 'leaf', 0);
  if (level >= 2) {
    windowPane(b, -0.15, 0.45, 0.19, 0, c.trim, 0.11);
    b.box(0.26, 0.03, 0.14, c.roof, 0.14, 0.38, 0.25, { rx: 0.28 }, 'rough');
  }
  if (level >= 3) {
    b.ball(0.11, LEAF, -0.35, 0.14, 0.3, {}, 'leaf', 1);
    b.ball(0.09, LEAF2, 0.36, 0.12, 0.32, {}, 'leaf', 1);
  }
  b.box(0.1, 0.28, 0.1, c.stone, -0.2, top + 0.06, -0.18, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.2, top + 0.38, -0.18));
  b.glowBox(0.045, 0.06, 0.045, '#ffc36b', 5, 0.26, 0.3, 0.22);
  b.light(0.16, 0.32, 0.38, '#ffd28a', 1.8);
}

function townhouse(b, c, level) {
  // tall narrow two-story European townhouse with stepped gable, shutters & wrought-iron balcony
  const w = 0.66, d = 0.62, h = 0.78 + (level - 1) * 0.26;
  b.box(0.86, 0.04, 0.86, c.stone, 0, 0, 0, {}, 'rough');
  b.box(w, 0.28, d, shade(c.stone, 1.05), 0, 0.04, -0.04, {}, 'rough');
  b.box(w, h - 0.28, d, c.wall, 0, 0.32, -0.04);
  b.box(w + 0.04, 0.035, d + 0.04, c.trim, 0, 0.31, -0.04);
  const top = 0.04 + h;
  b.gable(d, w, top, c.wall, c.roof, { pitch: 0.85, over: 0.06, z: -0.04, ry: Math.PI / 2 });
  // stepped front parapet along the gable edge
  for (let s = 0; s < 3; s++) b.box(w - s * 0.18, 0.08, 0.04, c.trim, 0, top + s * 0.09, d / 2 - 0.02);
  door(b, -0.16, d / 2 - 0.025, 0, c.trim, 0.28, 0.16);
  windowPane(b, 0.14, 0.14, d / 2 - 0.025, 0, c.trim, 0.13);
  for (const x of [-0.16, 0.16]) {
    windowPane(b, x, 0.48, d / 2 - 0.025, 0, c.trim, 0.13);
    // shutters flanking the upper windows
    for (const sx of [-1, 1]) b.box(0.035, 0.16, 0.015, c.roof, x + sx * 0.1, 0.47, d / 2 - 0.015);
  }
  // balcony
  b.box(0.56, 0.03, 0.14, DARK, 0, 0.4, d / 2 + 0.05);
  b.box(0.56, 0.09, 0.02, DARK, 0, 0.43, d / 2 + 0.11);
  if (level >= 2) {
    windowPane(b, -0.16, 0.76, d / 2 - 0.025, 0, c.trim, 0.12);
    windowPane(b, 0.16, 0.76, d / 2 - 0.025, 0, c.trim, 0.12);
  }
  if (level >= 3) windowPane(b, 0, top + 0.08, d / 2 - 0.01, 0, c.trim, 0.1);
  b.box(0.1, 0.24, 0.1, c.stone, 0.2, top + 0.1, -0.2, {}, 'rough');
  b.smoke.push(new THREE.Vector3(0.2, top + 0.38, -0.2));
  b.light(0, 0.42, 0.45, '#ffd08a', 2.0);
}

function rowhouse(b, c, level) {
  // 2x2 terrace row of three charming joined cottages with varied tones and front sidewalk
  b.box(1.9, 0.04, 1.9, c.stone, 0, 0, 0, {}, 'rough');
  b.box(1.86, 0.02, 0.46, shade(c.stone, 1.15), 0, 0.04, 0.66, {}, 'rough');
  const tints = [
    { w: c.wall, r: c.roof, dh: 0 },
    { w: shade(c.wall, 0.93), r: shade(c.roof, 1.12), dh: 0.08 },
    { w: shade(c.wall, 1.05), r: shade(c.roof, 0.88), dh: 0.02 },
  ];
  for (let k = 0; k < 3; k++) {
    const x = -0.58 + k * 0.58;
    const t = tints[k];
    const h = 0.5 + (level - 1) * 0.2 + t.dh;
    b.box(0.56, h, 0.82, t.w, x, 0.04, -0.16);
    b.box(0.57, 0.03, 0.84, c.trim, x, 0.04 + 0.34, -0.16);
    const top = 0.04 + h;
    b.gable(0.56, 0.82, top, t.w, t.r, { pitch: 0.62, over: 0.05, x, z: -0.16 });
    door(b, x + 0.12, 0.26, 0, c.trim, 0.28, 0.14);
    b.box(0.2, 0.035, 0.12, shade(c.stone, 1.1), x + 0.12, 0.04, 0.32, {}, 'rough');
    windowPane(b, x - 0.12, 0.19, 0.26, 0, c.trim, 0.12);
    windowPane(b, x - 0.12, 0.43, 0.26, 0, c.trim, 0.11);
    windowPane(b, x + 0.12, 0.43, 0.26, 0, c.trim, 0.11);
    if (level >= 2) windowPane(b, x, top - 0.1, 0.26, 0, c.trim, 0.1);
    b.box(0.08, 0.22, 0.08, c.stone, x - 0.16, top + 0.1, -0.34, {}, 'rough');
    if (k === 1) b.smoke.push(new THREE.Vector3(x - 0.16, top + 0.35, -0.34));
  }
  // front flower planters & warm streetlamp
  for (const x of [-0.82, -0.24, 0.34, 0.82]) {
    b.box(0.14, 0.08, 0.14, WOOD_D, x, 0.06, 0.56);
    b.ball(0.065, LEAF, x, 0.16, 0.56, {}, 'leaf', 0);
  }
  b.cyl(0.02, 0.03, 0.58, DARK, 0.78, 0.06, 0.78);
  b.glowBox(0.08, 0.09, 0.08, '#ffc36b', 6, 0.78, 0.64, 0.78);
  b.light(0.78, 0.7, 0.78, '#ffd08a', 2.0);
  b.light(-0.4, 0.36, 0.55, '#ffd08a', 1.6);
}

function boathouse(b, c, level) {
  // waterfront home: cottage on land half, wooden deck & pier extending over water (+z), moored rowboat
  b.box(0.86, 0.04, 0.52, c.stone, 0, 0, -0.2, {}, 'rough');
  const h = 0.38 + (level - 1) * 0.18;
  b.box(0.72, h, 0.46, c.wall, 0, 0.04, -0.2, {});
  const top = 0.04 + h;
  b.gable(0.72, 0.46, top, c.wall, c.roof, { pitch: 0.66, over: 0.08, z: -0.2 });
  door(b, -0.14, 0.04, 0, c.trim, 0.27, 0.15);
  windowPane(b, 0.16, 0.2, 0.04, 0, c.trim, 0.13);
  windowPane(b, 0.37, 0.2, -0.2, Math.PI / 2, c.trim, 0.12);
  // pier extending toward +z (water)
  b.box(0.82, 0.045, 0.38, WOOD, 0, 0.03, 0.22);
  b.box(0.36, 0.045, 0.74, WOOD, -0.18, 0.03, 0.72);
  for (const [x, z] of [[-0.34, 0.4], [0.34, 0.4], [-0.34, 0.96], [-0.02, 0.96]]) b.cyl(0.03, 0.035, 0.55, WOOD_D, x, -0.48, z);
  // moored wooden rowboat floating in the water beside pier (tile ground is +0.25 above water y=0)
  const boat = new THREE.Group();
  boat.add(partMesh(new THREE.BoxGeometry(0.24, 0.07, 0.46), '#8a5a38'));
  boat.add(partMesh(new THREE.BoxGeometry(0.18, 0.04, 0.38).translate(0, 0.03, 0), '#c9a06c'));
  boat.add(partMesh(new THREE.BoxGeometry(0.22, 0.02, 0.08).translate(0, 0.055, 0), '#6b4a33'));
  boat.position.set(0.24, -0.22, 0.86);
  boat.rotation.y = 0.22;
  boat.userData.bob = 1;
  b.part(boat);
  // pier lantern post
  b.cyl(0.02, 0.025, 0.46, WOOD_D, -0.32, 0.075, 0.98);
  b.glowBox(0.07, 0.08, 0.07, '#ffc36b', 6, -0.32, 0.54, 0.98);
  b.light(-0.28, 0.58, 0.98, '#ffd28a', 2.0);
  b.light(0.1, 0.35, 0.25, '#ffd28a', 1.4);
}

function courtyard(b, c, level) {
  // 2x2 U-shaped traditional courtyard house enclosing a serene garden tree & lantern
  b.box(1.88, 0.05, 1.88, c.stone, 0, 0, 0, {}, 'rough');
  const h = 0.42 + (level - 1) * 0.14;
  // rear main wing
  b.box(1.66, h, 0.54, c.wall, 0, 0.05, -0.58);
  b.gable(1.66, 0.54, 0.05 + h, c.wall, c.roof, { pitch: 0.58, over: 0.08, z: -0.58 });
  // left & right wings
  for (const sx of [-1, 1]) {
    b.box(0.46, h * 0.88, 0.96, c.wall, sx * 0.6, 0.05, 0.1);
    b.gable(0.96, 0.46, 0.05 + h * 0.88, c.wall, c.roof, { pitch: 0.6, over: 0.07, x: sx * 0.6, z: 0.1, ry: Math.PI / 2 });
    windowPane(b, sx * 0.36, 0.24, 0.1, sx > 0 ? -Math.PI / 2 : Math.PI / 2, c.trim, 0.13);
  }
  // front courtyard wall with open gateway
  for (const sx of [-1, 1]) {
    b.box(0.56, 0.28, 0.08, c.wall, sx * 0.52, 0.05, 0.78);
    b.box(0.6, 0.045, 0.12, c.roof, sx * 0.52, 0.33, 0.78, {}, 'rough');
  }
  // front gate canopy
  b.box(0.56, 0.05, 0.18, c.roof, 0, 0.42, 0.78, {}, 'rough');
  for (const sx of [-1, 1]) b.box(0.05, 0.37, 0.08, c.trim, sx * 0.23, 0.05, 0.78);
  // verandah windows & central tree
  door(b, 0, -0.3, 0, c.trim, 0.3, 0.18);
  for (const sx of [-1, 1]) windowPane(b, sx * 0.42, 0.26, -0.3, 0, c.trim, 0.14);
  b.box(0.54, 0.04, 0.54, '#6eb156', 0, 0.055, 0.14, {}, 'leaf');
  b.cyl(0.04, 0.06, 0.36, '#6a4630', 0, 0.09, 0.14, {}, 'rough', 6);
  b.ball(0.2, '#f49ec0', 0, 0.52, 0.14, {}, 'smooth', 1);
  b.ball(0.14, '#ffd2e4', 0.12, 0.46, 0.2, {}, 'smooth', 1);
  b.ball(0.14, '#f08ab4', -0.11, 0.48, 0.08, {}, 'smooth', 1);
  b.glowBox(0.06, 0.07, 0.06, '#ffc36b', 5, 0.22, 0.22, 0.36);
  b.light(0, 0.4, 0.25, '#ffd08a', 2.2);
  b.light(0, 0.45, 0.85, '#ffc36b', 1.6);
}

function manor(b, c, level) {
  // 2x2 stately grand manor with twin chimneys, classical pillared portico, dormers & hedge border
  b.box(1.9, 0.04, 1.9, '#64a650', 0, 0, 0, {}, 'leaf');
  // manicured front hedge border with open entry
  for (const sx of [-1, 1]) {
    b.box(0.58, 0.14, 0.12, LEAF2, sx * 0.62, 0.04, 0.86, {}, 'leaf');
    b.box(0.12, 0.14, 1.72, LEAF2, sx * 0.88, 0.04, 0, {}, 'leaf');
  }
  // stone foundation & entry steps
  b.box(1.56, 0.12, 1.06, c.stone, 0, 0.04, -0.14, {}, 'rough');
  for (let k = 0; k < 2; k++) b.box(0.64 - k * 0.06, 0.05, 0.28 - k * 0.08, shade(c.stone, 1.12), 0, 0.04 + k * 0.05, 0.52 - k * 0.04, {}, 'rough');
  const h = 0.66 + (level - 1) * 0.16;
  // central hall + two wings
  b.box(0.84, h + 0.12, 0.96, c.wall, 0, 0.16, -0.14);
  for (const sx of [-1, 1]) {
    b.box(0.4, h, 0.8, shade(c.wall, 0.96), sx * 0.56, 0.16, -0.18);
    b.gable(0.4, 0.8, 0.16 + h, shade(c.wall, 0.96), c.roof, { pitch: 0.64, over: 0.06, x: sx * 0.56, z: -0.18 });
    windowPane(b, sx * 0.56, 0.34, 0.23, 0, c.trim, 0.13);
    windowPane(b, sx * 0.56, 0.6, 0.23, 0, c.trim, 0.13);
  }
  const top = 0.16 + h + 0.12;
  b.gable(0.84, 0.96, top, c.wall, c.roof, { pitch: 0.58, over: 0.08, z: -0.14 });
  // classical portico
  for (let k = 0; k < 4; k++) b.cyl(0.032, 0.036, 0.44, '#f4efe6', -0.24 + k * 0.16, 0.16, 0.46, {}, 'smooth', 8);
  b.box(0.62, 0.05, 0.18, '#f4efe6', 0, 0.6, 0.44);
  b.prism(0.64, 0.2, 0.12, '#f4efe6', 0, 0.65, 0.44);
  door(b, 0, 0.35, 0, c.trim, 0.34, 0.2);
  for (const sx of [-1, 1]) windowPane(b, sx * 0.24, 0.68, 0.35, 0, c.trim, 0.13);
  // twin chimneys
  for (const sx of [-1, 1]) {
    b.box(0.12, 0.38, 0.12, '#9e5344', sx * 0.34, top + 0.04, -0.34, {}, 'rough');
  }
  b.smoke.push(new THREE.Vector3(-0.34, top + 0.46, -0.34));
  // twin gate lamps
  for (const sx of [-1, 1]) {
    b.cyl(0.02, 0.03, 0.42, DARK, sx * 0.32, 0.04, 0.84);
    b.glowBall(0.042, '#ffe09a', 6, sx * 0.32, 0.48, 0.84);
  }
  b.light(0, 0.5, 0.72, '#ffd898', 2.4);
  b.light(0, 0.6, 0.1, '#ffd08a', 1.6);
}

// ---- Production (+7)

function berryfarm(b, c, level, biome) {
  const soil = biome === 'gurun' ? '#b88a56' : '#6d4a30';
  b.box(0.92, 0.04, 0.92, soil, 0, 0, 0, {}, 'rough');
  // wooden border frame
  for (const s of [-1, 1]) {
    b.box(0.92, 0.06, 0.04, WOOD, 0, 0.04, s * 0.44);
    b.box(0.04, 0.06, 0.86, WOOD, s * 0.44, 0.04, 0);
  }
  // 3 rows of leafy berry shrubs & bright berries / pumpkins
  const berries = ['#e03850', '#4876d8', '#f28c28'];
  for (let r = 0; r < 3; r++) {
    const z = -0.26 + r * 0.26;
    b.box(0.74, 0.02, 0.02, WOOD_D, 0, 0.18, z);
    for (let k = 0; k < 4; k++) {
      const x = -0.27 + k * 0.18;
      b.ball(0.095, k % 2 ? LEAF : LEAF2, x, 0.13, z, { sy: 0.85 }, 'leaf', 1);
      b.ball(0.028, berries[(r + k) % 3], x + 0.04, 0.16, z + 0.06, {}, 'smooth', 0);
      b.ball(0.026, berries[(r + k + 1) % 3], x - 0.04, 0.18, z - 0.04, {}, 'smooth', 0);
    }
  }
  // harvest basket
  b.cyl(0.07, 0.055, 0.09, '#b88854', 0.32, 0.04, 0.3, {}, 'rough', 8);
  b.ball(0.05, '#e03850', 0.32, 0.13, 0.3, { sy: 0.65 }, 'smooth', 0);
}

function apiary(b, c, level) {
  b.box(0.92, 0.04, 0.92, '#76b858', 0, 0, 0, {}, 'leaf');
  // 3 wooden beehives on legs
  const hives = [[-0.26, -0.18], [0.02, -0.24], [0.28, -0.12]];
  for (let k = 0; k < Math.min(3, 1 + level); k++) {
    const [x, z] = hives[k];
    for (const sx of [-1, 1]) b.box(0.025, 0.1, 0.025, WOOD_D, x + sx * 0.07, 0.04, z);
    b.box(0.18, 0.1, 0.16, '#f4e0a0', x, 0.14, z);
    b.box(0.18, 0.09, 0.16, '#e8ca74', x, 0.24, z);
    b.prism(0.22, 0.2, 0.08, c.roof, x, 0.33, z);
    b.box(0.08, 0.025, 0.02, '#3a2414', x, 0.16, z + 0.085);
  }
  // honey table & glowing amber honey jars
  b.box(0.32, 0.12, 0.16, WOOD, -0.18, 0.04, 0.28);
  for (let k = 0; k < 3; k++) b.cyl(0.028, 0.03, 0.065, '#f5b22a', -0.26 + k * 0.08, 0.16, 0.28, {}, 'smooth', 8);
  // wildflowers around hives
  for (const [x, z, col] of [[0.28, 0.28, '#ffd23d'], [0.16, 0.34, '#ff8fb1'], [0.36, 0.16, '#ffffff'], [-0.36, 0.12, '#b58cff']]) {
    b.cyl(0.01, 0.01, 0.07, LEAF, x, 0.04, z, {}, 'leaf', 4);
    b.ball(0.032, col, x, 0.12, z, {}, 'smooth', 0);
  }
  b.cyl(0.015, 0.02, 0.38, WOOD_D, 0.36, 0.04, 0.36);
  b.glowBall(0.04, '#ffcf68', 5, 0.36, 0.44, 0.36);
  b.light(0.36, 0.46, 0.36, '#ffd27a', 1.5);
}

function herbgarden(b, c, level) {
  b.box(0.92, 0.04, 0.92, '#c9b898', 0, 0, 0, {}, 'rough');
  // 3 stepped stone herb beds
  const herbs = ['#5cb870', '#9e7ad8', '#7cd098'];
  for (let r = 0; r < 3; r++) {
    const z = -0.28 + r * 0.28;
    b.box(0.68, 0.08, 0.18, c.stone, -0.06, 0.04, z, {}, 'rough');
    b.box(0.62, 0.03, 0.12, '#62442e', -0.06, 0.11, z, {}, 'rough');
    for (let k = 0; k < 4; k++) {
      b.ball(0.055, herbs[r], -0.28 + k * 0.15, 0.16, z, { sy: 0.85 }, 'leaf', 0);
    }
  }
  // herb drying rack on right
  for (const z of [-0.26, 0.26]) b.box(0.03, 0.38, 0.03, WOOD_D, 0.38, 0.04, z);
  b.box(0.03, 0.03, 0.56, WOOD, 0.38, 0.4, 0);
  for (let k = 0; k < 4; k++) b.cone(0.035, 0.11, k % 2 ? '#78a862' : '#a884d8', 0.38, 0.28, -0.18 + k * 0.12, { rx: Math.PI }, 'leaf', 6);
  b.glowBox(0.05, 0.06, 0.05, '#ffe09a', 5, 0.38, 0.44, 0.26);
  b.light(0.38, 0.48, 0.26, '#ffe09a', 1.4);
}

function dairy(b, c, level) {
  // 2x2 rustic creamery barn with cheese cellar, fenced meadow, milk churns & hay bales
  b.box(1.88, 0.04, 1.88, '#7ab85a', 0, 0, 0, {}, 'leaf');
  // main barn on left
  const wall = c.wall === STYLE.desa.wall ? '#c94c3c' : c.wall;
  const h = 0.54 + (level - 1) * 0.12;
  b.box(0.86, h, 0.96, wall, -0.44, 0.04, -0.18);
  b.gable(0.86, 0.96, 0.04 + h, wall, c.roof, { pitch: 0.72, over: 0.08, x: -0.44, z: -0.18 });
  // white barn door trim
  b.box(0.34, 0.38, 0.025, '#f4efe6', -0.44, 0.04, 0.31);
  b.box(0.28, 0.34, 0.03, shade(wall, 0.82), -0.44, 0.06, 0.315);
  windowPane(b, -0.44, 0.04 + h + 0.14, 0.31, 0, '#f4efe6', 0.12);
  // stone cheese cellar on back right
  b.box(0.68, 0.42, 0.62, c.stone, 0.44, 0.04, -0.34, {}, 'rough');
  b.gable(0.68, 0.62, 0.46, c.stone, shade(c.roof, 0.9), { pitch: 0.52, over: 0.06, x: 0.44, z: -0.34 });
  door(b, 0.44, -0.02, 0, WOOD_D, 0.28, 0.16);
  // silver milk churns & golden hay bales in front yard
  for (let k = 0; k < 3; k++) {
    b.cyl(0.045, 0.055, 0.14, '#d4dce6', -0.06 + k * 0.11, 0.04, 0.42, {}, 'smooth', 8);
    b.cyl(0.03, 0.045, 0.03, '#eef3fa', -0.06 + k * 0.11, 0.18, 0.42, {}, 'smooth', 8);
  }
  for (let k = 0; k < 3; k++) b.cyl(0.11, 0.11, 0.2, '#e6c65a', 0.48 + (k % 2) * 0.24, 0.14 + Math.floor(k / 2) * 0.18, 0.42, { rx: Math.PI / 2 }, 'rough', 8);
  // wooden paddock rail
  for (let k = 0; k < 5; k++) b.box(0.03, 0.16, 0.03, WOOD_D, 0.12 + k * 0.18, 0.04, 0.82);
  b.box(0.76, 0.025, 0.025, WOOD, 0.48, 0.15, 0.82);
  b.light(-0.44, 0.42, 0.56, '#ffd28a', 2.0);
}

function greenhouse(b, c, level) {
  // 2x2 glass-and-iron conservatory with hollow dwarf wall, indoor crop beds, arched glass & warm grow lights
  b.box(1.88, 0.04, 1.88, c.stone, 0, 0, 0, {}, 'rough');
  const brick = '#b56046', iron = '#f0f4f8', glass = '#a8e2f6';
  // hollow perimeter brick dwarf wall (4 distinct walls so interior is recessed, zero z-fighting!)
  b.box(1.62, 0.2, 0.1, brick, 0, 0.04, -0.68, {}, 'rough');
  b.box(0.62, 0.2, 0.1, brick, -0.5, 0.04, 0.68, {}, 'rough');
  b.box(0.62, 0.2, 0.1, brick, 0.5, 0.04, 0.68, {}, 'rough');
  b.box(0.1, 0.2, 1.26, brick, -0.76, 0.04, 0, {}, 'rough');
  b.box(0.1, 0.2, 1.26, brick, 0.76, 0.04, 0, {}, 'rough');
  // interior raised soil rows & lush crops clearly visible
  for (const x of [-0.4, 0, 0.4]) {
    b.box(0.24, 0.08, 1.1, '#6a462e', x, 0.04, -0.02, {}, 'rough');
    for (let k = 0; k < 5; k++) {
      b.ball(0.08, k % 2 ? '#50b858' : '#74cf64', x, 0.18, -0.44 + k * 0.22, { sy: 0.9 }, 'leaf', 0);
      if (k % 2 === 0) b.ball(0.03, '#f0544f', x + 0.04, 0.22, -0.44 + k * 0.22, {}, 'smooth', 0);
    }
  }
  // glass walls & pitched glass roof inset cleanly inside iron ribs
  b.box(1.5, 0.44, 0.03, glass, 0, 0.24, -0.68, {}, 'smooth');
  b.box(0.56, 0.44, 0.03, glass, -0.5, 0.24, 0.68, {}, 'smooth');
  b.box(0.56, 0.44, 0.03, glass, 0.5, 0.24, 0.68, {}, 'smooth');
  b.box(0.03, 0.44, 1.32, glass, -0.76, 0.24, 0, {}, 'smooth');
  b.box(0.03, 0.44, 1.32, glass, 0.76, 0.24, 0, {}, 'smooth');
  b.prism(1.52, 1.36, 0.42, '#c8f0fc', 0, 0.68, 0, {}, 'smooth');
  // proud white iron frame ribs (+0.02 clearance outside glass!)
  for (let k = 0; k < 5; k++) {
    const x = -0.76 + k * 0.38;
    b.box(0.04, 0.46, 0.05, iron, x, 0.24, 0.7);
    b.box(0.04, 0.46, 0.05, iron, x, 0.24, -0.7);
    b.box(0.04, 0.04, 0.84, iron, x, 0.88, 0.34, { rx: 0.55 });
    b.box(0.04, 0.04, 0.84, iron, x, 0.88, -0.34, { rx: -0.55 });
  }
  b.box(1.62, 0.05, 0.05, iron, 0, 1.1, 0);
  // arched glass entryway & warm night glow-lamps inside
  b.box(0.38, 0.46, 0.05, iron, 0, 0.04, 0.74);
  b.glowBox(0.28, 0.4, 0.04, '#ffe59c', 4.5, 0, 0.06, 0.76, {}, '#7ec8e8');
  for (const x of [-0.45, 0, 0.45]) b.glowBall(0.055, '#ffe08a', 5.5, x, 0.74, 0, '#9bd6ec');
  b.light(0, 0.65, 0.1, '#ffe49e', 2.4);
  b.light(0, 0.45, 0.85, '#ffe49e', 1.6);
}

function carpenter(b, c, level) {
  // cozy joinery / furniture workshop with open bay, workbench, stacked chairs & planks
  b.box(0.92, 0.04, 0.92, '#8e6d4b', 0, 0, 0, {}, 'rough');
  const h = 0.42 + (level - 1) * 0.12;
  b.box(0.66, h, 0.52, c.wall, -0.06, 0.04, -0.16);
  b.gable(0.66, 0.52, 0.04 + h, c.wall, c.roof, { pitch: 0.6, over: 0.08, x: -0.06, z: -0.16 });
  // timber crossbeams & warm workshop window
  door(b, -0.2, 0.11, 0, WOOD_D, 0.28, 0.16);
  windowPane(b, 0.1, 0.24, 0.11, 0, c.trim, 0.14);
  // outdoor woodworking bench & finished chair display
  b.box(0.42, 0.14, 0.16, WOOD, -0.18, 0.04, 0.3);
  b.box(0.36, 0.025, 0.1, '#dfb986', -0.18, 0.185, 0.3);
  // tiny finished wooden chair on display
  b.box(0.11, 0.08, 0.11, '#b57b4a', 0.26, 0.04, 0.28);
  b.box(0.11, 0.12, 0.025, '#b57b4a', 0.26, 0.12, 0.23);
  // stacked seasoned planks along side
  for (let k = 0; k < 3 + level; k++) b.box(0.16, 0.03, 0.38, k % 2 ? '#e2be88' : '#cca46e', 0.36, 0.04 + k * 0.035, -0.16);
  b.box(0.1, 0.28, 0.1, c.stone, -0.24, 0.04 + h + 0.06, -0.26, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.24, 0.04 + h + 0.38, -0.26));
  b.light(0, 0.35, 0.36, '#ffd08a', 1.8);
}

function foundry(b, c, level) {
  // iron foundry & forge: brick hall, tall smokestack, glowing open forge hearth, heavy anvil & ingots
  b.box(0.92, 0.04, 0.92, '#626670', 0, 0, 0, {}, 'rough');
  const h = 0.44 + (level - 1) * 0.12;
  b.box(0.64, h, 0.54, '#7d4438', -0.08, 0.04, -0.16, {}, 'rough');
  b.gable(0.64, 0.54, 0.04 + h, '#7d4438', '#424652', { pitch: 0.52, over: 0.06, x: -0.08, z: -0.16 });
  // tall tapered foundry chimney
  b.cyl(0.08, 0.13, 0.85, '#5a3a32', 0.22, 0.32, -0.28, {}, 'rough', 8);
  b.smoke.push(new THREE.Vector3(0.22, 1.22, -0.28));
  // roaring forge hearth opening
  b.box(0.26, 0.22, 0.05, '#242026', -0.18, 0.04, 0.12);
  b.glowBox(0.2, 0.16, 0.035, '#ff7828', 7.5, -0.18, 0.055, 0.14, {}, '#ff7828', true);
  // heavy iron anvil on oak stump & cooling water tub (recessed!)
  b.cyl(0.06, 0.07, 0.1, WOOD_D, 0.26, 0.04, 0.26, {}, 'rough', 8);
  b.box(0.16, 0.06, 0.08, '#383c48', 0.26, 0.14, 0.26, {}, 'smooth');
  b.cyl(0.08, 0.075, 0.12, WOOD_D, -0.26, 0.04, 0.32, {}, 'rough', 8);
  b.cyl(0.062, 0.062, 0.02, '#5cc2e0', -0.26, 0.145, 0.32, {}, 'smooth', 8);
  // stacked iron ingots
  for (let k = 0; k < 2 + level; k++) b.box(0.12, 0.04, 0.06, '#9ca4b4', 0.02, 0.04 + (k % 2) * 0.045, 0.34 - Math.floor(k / 2) * 0.07, {}, 'smooth');
  b.light(-0.18, 0.25, 0.36, '#ff8e40', 2.5);
}

// ---- Services (+7)

function teahouse(b, c, level) {
  // cozy timber tea house with sweeping roof, warm shoji windows, patio tea table, parasol & hanging lanterns
  b.box(0.92, 0.04, 0.92, '#c8b698', 0, 0, 0, {}, 'rough');
  const h = 0.4 + (level - 1) * 0.14;
  b.box(0.7, h, 0.5, c.wall, 0, 0.04, -0.18);
  // tiered sweeping roof
  b.hip(0.92, 0.28, c.roof, 0, 0.04 + h, -0.18, 'rough');
  b.box(0.76, 0.035, 0.56, WOOD_D, 0, 0.04 + h, -0.18);
  // glowing warm shoji sliding doors
  for (const sx of [-1, 1]) {
    b.box(0.22, 0.26, 0.025, WOOD_D, sx * 0.17, 0.06, 0.075);
    b.glowBox(0.18, 0.22, 0.02, '#ffe09c', 4.5, sx * 0.17, 0.08, 0.085);
  }
  // patio tea table + red parasol
  b.cyl(0.13, 0.13, 0.03, WOOD, -0.18, 0.14, 0.3, {}, 'solid', 8);
  b.cyl(0.025, 0.03, 0.1, WOOD_D, -0.18, 0.04, 0.3);
  b.ball(0.032, '#f4efe6', -0.18, 0.19, 0.3, { sy: 0.8 }, 'smooth', 0);
  b.cyl(0.015, 0.015, 0.44, WOOD_D, -0.18, 0.04, 0.3);
  b.cone(0.22, 0.09, '#d84e42', -0.18, 0.44, 0.3, {}, 'smooth', 8);
  // twin hanging warm porch lanterns
  for (const sx of [-1, 1]) b.glowBall(0.042, '#ff9a5a', 6, sx * 0.32, 0.36, 0.12, '#c85038');
  b.light(0, 0.38, 0.35, '#ffd08a', 2.0);
}

function florist(b, c, level) {
  // bright corner flower shop with striped awning, tiered flower buckets & hanging baskets
  b.box(0.92, 0.04, 0.92, '#d8d0c0', 0, 0, 0, {}, 'rough');
  const h = 0.44 + (level - 1) * 0.14;
  b.box(0.7, h, 0.5, c.wall, 0, 0.04, -0.16);
  b.gable(0.7, 0.5, 0.04 + h, c.wall, c.roof, { pitch: 0.62, over: 0.08, z: -0.16 });
  door(b, -0.18, 0.1, 0, '#5a8f68', 0.29, 0.16);
  windowPane(b, 0.14, 0.2, 0.1, 0, '#f4f1ea', 0.18);
  // scalloped striped awning
  for (let k = 0; k < 5; k++) b.box(0.13, 0.03, 0.2, k % 2 ? '#f4f1ea' : '#e8688c', -0.26 + k * 0.13, 0.34, 0.19, { rx: 0.3 }, 'smooth');
  // tiered flower display rack overflowing with bouquets
  b.box(0.68, 0.07, 0.16, WOOD, 0, 0.04, 0.32);
  const cols = ['#ff7aa8', '#ffd23d', '#b58cff', '#ff6454', '#7fd8ff', '#ffffff'];
  for (let k = 0; k < 6; k++) {
    const x = -0.26 + k * 0.104;
    b.cyl(0.036, 0.03, 0.07, '#c8724e', x, 0.11, 0.32, {}, 'rough', 6);
    b.ball(0.048, cols[k], x, 0.2, 0.32, {}, 'smooth', 0);
  }
  b.light(0, 0.35, 0.36, '#ffe0a8', 1.8);
}

function postoffice(b, c, level) {
  // crisp town post office with iconic red postbox, mail parcel cart & rooftop pennant
  b.box(0.92, 0.04, 0.92, '#c0c4ce', 0, 0, 0, {}, 'rough');
  const h = 0.46 + (level - 1) * 0.14;
  b.box(0.72, h, 0.54, c.wall === STYLE.desa.wall ? '#efe8dc' : c.wall, 0, 0.04, -0.14);
  b.box(0.76, 0.05, 0.58, '#385488', 0, 0.04 + h, -0.14);
  b.hip(0.78, 0.26, c.roof === STYLE.desa.roof ? '#385488' : c.roof, 0, 0.09 + h, -0.14);
  door(b, 0, 0.14, 0, '#c83e36', 0.3, 0.18);
  for (const sx of [-1, 1]) windowPane(b, sx * 0.23, 0.24, 0.14, 0, '#385488', 0.12);
  // golden envelope plaque above door
  b.box(0.18, 0.09, 0.02, '#ffd23d', 0, 0.4, 0.14, {}, 'smooth');
  // iconic red pillar postbox outside
  b.cyl(0.055, 0.06, 0.24, '#d8323a', 0.32, 0.04, 0.32, {}, 'smooth', 8);
  b.dome(0.06, '#d8323a', 0.32, 0.28, 0.32, {}, 'smooth', 8);
  b.box(0.05, 0.015, 0.02, '#1e2028', 0.32, 0.22, 0.375);
  // parcel cart on left
  b.box(0.24, 0.08, 0.16, WOOD, -0.26, 0.08, 0.32);
  b.box(0.1, 0.08, 0.1, '#d8b07a', -0.3, 0.16, 0.32);
  b.box(0.09, 0.06, 0.09, '#e6c894', -0.2, 0.16, 0.31);
  b.cyl(0.012, 0.012, 0.26, DARK, 0, 0.33 + h, -0.14);
  b.part(flagPart('#385488', 0.012, 0.48 + h, -0.14, 0.16, 0.09));
  b.light(0, 0.38, 0.38, '#ffe09a', 1.9);
}

function bookshop(b, c, level) {
  // storybook timber bookshop with glowing bow window, outdoor bookstall & warm reading lamp
  b.box(0.92, 0.04, 0.92, '#c8beae', 0, 0, 0, {}, 'rough');
  const h = 0.48 + (level - 1) * 0.16;
  b.box(0.7, h, 0.52, c.wall, 0, 0.04, -0.14);
  // half-timber corner beams
  for (const sx of [-1, 1]) b.box(0.045, h, 0.54, WOOD_D, sx * 0.34, 0.04, -0.14);
  b.gable(0.7, 0.52, 0.04 + h, c.wall, c.roof, { pitch: 0.72, over: 0.08, z: -0.14 });
  door(b, -0.18, 0.13, 0, '#3a5a48', 0.29, 0.15);
  // projecting bay book window
  b.box(0.28, 0.26, 0.08, WOOD_D, 0.14, 0.1, 0.15);
  b.glowBox(0.22, 0.2, 0.03, '#ffd990', 4.5, 0.14, 0.13, 0.19);
  for (let s = 0; s < 3; s++) b.box(0.2, 0.02, 0.025, ['#c94a3d', '#3f6fb0', '#e2b33c'][s], 0.14, 0.16 + s * 0.06, 0.205);
  if (level >= 2) windowPane(b, 0, 0.46, 0.13, 0, WOOD_D, 0.12);
  // outdoor bookstall cart
  b.box(0.28, 0.12, 0.14, WOOD, -0.22, 0.04, 0.34);
  for (let k = 0; k < 4; k++) b.box(0.05, 0.07, 0.08, ['#c94a3d', '#3f6fb0', '#4d8f45', '#d8a84a'][k], -0.31 + k * 0.06, 0.16, 0.34, {}, 'smooth');
  b.light(0.14, 0.35, 0.4, '#ffd990', 2.0);
}

function inn(b, c, level) {
  // 2x2 welcoming two-story village inn with timber balcony, dormers, hanging lantern sign & outdoor dining tables
  b.box(1.9, 0.04, 1.9, c.stone, 0, 0, 0, {}, 'rough');
  const h = 0.64 + (level - 1) * 0.16;
  b.box(1.42, 0.34, 0.86, shade(c.stone, 1.04), 0, 0.04, -0.28, {}, 'rough');
  b.box(1.48, h - 0.34, 0.92, c.wall, 0, 0.38, -0.28);
  // half-timber frame accents
  for (const x of [-0.72, -0.24, 0.24, 0.72]) b.box(0.05, h - 0.34, 0.94, WOOD_D, x, 0.38, -0.28);
  const top = 0.04 + h;
  b.gable(1.48, 0.92, top, c.wall, c.roof, { pitch: 0.62, over: 0.1, z: -0.28 });
  // upper balcony + flower boxes
  b.box(0.84, 0.04, 0.18, WOOD, 0, 0.38, 0.25);
  b.box(0.84, 0.1, 0.03, WOOD_D, 0, 0.42, 0.33);
  door(b, 0, 0.16, 0, WOOD_D, 0.32, 0.2);
  for (const sx of [-1, 1]) {
    windowPane(b, sx * 0.48, 0.18, 0.16, 0, WOOD_D, 0.15);
    windowPane(b, sx * 0.48, 0.48, 0.19, 0, WOOD_D, 0.14);
    windowPane(b, sx * 0.18, 0.48, 0.19, 0, WOOD_D, 0.13);
  }
  // chimney
  b.box(0.14, 0.42, 0.14, '#9a5446', -0.52, top + 0.06, -0.44, {}, 'rough');
  b.smoke.push(new THREE.Vector3(-0.52, top + 0.52, -0.44));
  // hanging timber lantern sign post by entry
  b.cyl(0.025, 0.03, 0.56, WOOD_D, 0.68, 0.04, 0.42);
  b.box(0.24, 0.025, 0.025, WOOD_D, 0.56, 0.56, 0.42);
  b.box(0.16, 0.12, 0.02, '#e2b33c', 0.52, 0.42, 0.42, {}, 'smooth');
  b.glowBall(0.045, '#ffc870', 6, 0.42, 0.48, 0.42);
  // 2 patio tables with umbrellas
  for (const sx of [-1, 1]) {
    const tx = sx * 0.46;
    b.cyl(0.16, 0.16, 0.03, WOOD, tx, 0.15, 0.64, {}, 'solid', 8);
    b.cyl(0.03, 0.035, 0.11, WOOD_D, tx, 0.04, 0.64);
    b.cyl(0.015, 0.015, 0.42, WOOD_D, tx, 0.04, 0.64);
    b.cone(0.24, 0.1, sx < 0 ? '#c94a3d' : '#3f6fb0', tx, 0.42, 0.64, {}, 'smooth', 8);
  }
  b.light(0, 0.46, 0.55, '#ffd088', 2.4);
  b.light(0.55, 0.5, 0.45, '#ffc870', 1.6);
}

function bathhouse(b, c, level) {
  // 2x2 serene cedar bathhouse with RECESSED turquoise mineral spring pool (zero z-fighting!), lanterns & steam
  b.box(1.9, 0.04, 1.9, '#b8b0a0', 0, 0, 0, {}, 'rough');
  // cedar bath hall along rear
  const h = 0.48 + (level - 1) * 0.12;
  b.box(1.56, h, 0.62, c.wall === STYLE.desa.wall ? '#a87c54' : c.wall, 0, 0.04, -0.54);
  b.gable(1.56, 0.62, 0.04 + h, c.wall === STYLE.desa.wall ? '#a87c54' : c.wall, c.roof, { pitch: 0.56, over: 0.12, z: -0.54 });
  for (const x of [-0.46, 0, 0.46]) {
    b.box(0.26, 0.3, 0.025, WOOD_D, x, 0.08, -0.22);
    b.glowBox(0.2, 0.24, 0.02, '#ffe0a0', 4.5, x, 0.11, -0.21);
  }
  // hollow 4-sided stone pool rim in front (floor y=0.04, water y=0.14, rim top y=0.22 -> zero z-fighting!)
  const rim = '#8e929c';
  b.box(1.36, 0.18, 0.12, rim, 0, 0.04, -0.06, {}, 'rough');
  b.box(1.36, 0.18, 0.12, rim, 0, 0.04, 0.78, {}, 'rough');
  b.box(0.12, 0.18, 0.72, rim, -0.62, 0.04, 0.36, {}, 'rough');
  b.box(0.12, 0.18, 0.72, rim, 0.62, 0.04, 0.36, {}, 'rough');
  // recessed turquoise mineral pool surface
  const pool = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.04, 0.7), mats.water());
  pool.position.set(0, 0.14, 0.36);
  pool.castShadow = false;
  pool.receiveShadow = true;
  b.part(pool);
  // decorative spa boulders, wooden tub & bamboo screen sides
  for (const [x, z, r] of [[-0.54, 0.08, 0.12], [0.54, 0.12, 0.14], [0.48, 0.66, 0.1]]) b.ball(r, '#7a7e88', x, 0.22, z, { sy: 0.65 }, 'rough', 0);
  b.cyl(0.06, 0.05, 0.07, '#c89e68', -0.46, 0.22, 0.78, {}, 'solid', 8);
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 6; k++) b.cyl(0.025, 0.028, 0.42, k % 2 ? '#7ea85a' : '#6c964c', sx * 0.86, 0.04, -0.1 + k * 0.16, {}, 'solid', 6);
  }
  // twin warm stone lanterns flanking pool
  for (const sx of [-1, 1]) {
    b.box(0.12, 0.18, 0.12, rim, sx * 0.74, 0.04, 0.78, {}, 'rough');
    b.glowBox(0.08, 0.09, 0.08, '#ffd27a', 6, sx * 0.74, 0.22, 0.78);
    b.cone(0.11, 0.07, rim, sx * 0.74, 0.31, 0.78, { ry: Math.PI / 4 }, 'rough', 4);
  }
  b.smoke.push(new THREE.Vector3(0, 0.28, 0.36));
  b.light(0, 0.4, 0.45, '#ffd898', 2.4);
}

function clockpavilion(b, c, level) {
  // arched town clock belfry with live animated clock hands, copper spire & warm glow
  b.box(0.84, 0.08, 0.84, c.stone, 0, 0, 0, {}, 'rough');
  // 4 corner masonry piers creating an open vaulted base
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.14, 0.48, 0.14, c.wall, sx * 0.24, 0.08, sz * 0.24, {}, 'rough');
  b.glowBall(0.06, '#ffe09a', 5.5, 0, 0.44, 0);
  // upper clock chamber
  const mid = 0.56;
  b.box(0.66, 0.06, 0.66, c.trim, 0, mid, 0);
  const th = 0.48 + (level - 1) * 0.12;
  b.box(0.56, th, 0.56, c.wall, 0, mid + 0.06, 0);
  b.box(0.62, 0.06, 0.62, c.trim, 0, mid + 0.06 + th, 0);
  // verdigris copper pyramid spire & golden finial
  b.hip(0.68, 0.48, '#4a8e7c', 0, mid + 0.12 + th, 0, 'smooth');
  b.cyl(0.015, 0.015, 0.2, '#ffd23d', 0, mid + 0.58 + th, 0, {}, 'smooth', 6);
  b.ball(0.04, '#ffd23d', 0, mid + 0.76 + th, 0, {}, 'smooth', 0);
  // illuminated clock faces with dark bronze bezel on front & right so they pop at every angle
  const cy = mid + 0.06 + th * 0.52;
  for (const [x, z, ry] of [[0, 0.285, 0], [0.285, 0, Math.PI / 2]]) {
    const bezel = new THREE.CylinderGeometry(0.18, 0.18, 0.018, 16);
    bezel.rotateX(Math.PI / 2);
    b.add('solid', bezel, DARK, { x, y: cy, z, ry });
    const face = new THREE.CircleGeometry(0.15, 16);
    const fx = ry ? x + 0.012 : x, fz = ry ? z : z + 0.012;
    b.add('glow|#fff4cf|4.0|#ffffff|0', face, '#ffffff', { x: fx, y: cy, z: fz, ry });
  }
  const mkHand = (len, w) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, 0.01), mats.solid());
    paint(m.geometry, '#1b1d24');
    m.geometry.translate(0, len / 2, 0);
    return m;
  };
  for (const [x, z, ry] of [[0, 0.304, 0], [0.304, 0, Math.PI / 2]]) {
    const hands = new THREE.Group();
    const hour = mkHand(0.085, 0.024), minute = mkHand(0.12, 0.015);
    hands.add(hour, minute);
    hands.position.set(x, cy, z);
    hands.rotation.y = ry;
    hands.userData.clock = { hour, minute };
    b.part(hands);
  }
  b.light(0, cy, 0.52, '#fff0be', 2.2);
}

// ---- Decorations (+20!)

function hedge(b, c) {
  b.box(0.94, 0.05, 0.34, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.92, 0.28, 0.28, LEAF2, 0, 0.05, 0, {}, 'leaf');
  b.box(0.88, 0.07, 0.24, LEAF, 0, 0.33, 0, {}, 'leaf');
  for (const [x, z, col] of [[-0.3, 0.13, '#ff94b8'], [0.05, 0.13, '#ffe066'], [0.32, -0.12, '#ffffff'], [-0.12, -0.12, '#ff94b8']]) {
    b.ball(0.028, col, x, 0.32, z, {}, 'smooth', 0);
  }
}

function fenceWood(b, c) {
  for (let k = 0; k < 4; k++) b.box(0.06, 0.34, 0.06, WOOD_D, -0.42 + k * 0.28, 0, 0);
  b.box(0.94, 0.04, 0.03, WOOD, 0, 0.12, 0);
  b.box(0.94, 0.04, 0.03, WOOD, 0, 0.26, 0);
  for (let k = 0; k < 7; k++) b.box(0.04, 0.28, 0.02, '#c89e6c', -0.36 + k * 0.12, 0.03, 0.025);
  // tiny warm cap lantern on left post
  b.glowBox(0.045, 0.05, 0.045, '#ffc870', 4.5, -0.42, 0.34, 0);
  b.light(-0.42, 0.42, 0, '#ffd08a', 0.9);
}

function stoneWall(b, c) {
  b.box(0.96, 0.14, 0.26, shade(c.stone, 0.92), 0, 0, 0, {}, 'rough');
  for (let k = 0; k < 4; k++) b.box(0.22, 0.14, 0.22, shade(c.stone, k % 2 ? 1.08 : 0.96), -0.34 + k * 0.227, 0.14, 0, {}, 'rough');
  b.box(0.98, 0.05, 0.3, shade(c.stone, 1.15), 0, 0.28, 0, {}, 'rough');
  for (const sx of [-1, 1]) b.box(0.18, 0.39, 0.32, shade(c.stone, 1.05), sx * 0.42, 0, 0, {}, 'rough');
  b.ball(0.06, LEAF, -0.22, 0.34, 0.08, { sy: 0.5 }, 'leaf', 0);
}

function signpost(b, c) {
  b.cyl(0.24, 0.28, 0.05, c.stone, 0, 0, 0, {}, 'rough', 8);
  // crossroads sign pole with 3 angled arrow boards
  b.cyl(0.032, 0.038, 0.66, WOOD_D, -0.06, 0.05, 0, {}, 'solid', 6);
  b.box(0.28, 0.075, 0.02, '#e8cfa0', 0.06, 0.54, 0.02, { ry: 0.2 });
  b.box(0.26, 0.07, 0.02, '#d8b680', -0.14, 0.44, -0.02, { ry: -0.35 });
  b.box(0.22, 0.065, 0.02, '#f0dbb0', 0.04, 0.34, 0.02, { ry: -0.5 });
  // miniature notice board on right
  b.box(0.26, 0.2, 0.03, WOOD, 0.18, 0.18, -0.14);
  b.box(0.08, 0.09, 0.01, '#f4efe6', 0.12, 0.23, -0.12, {}, 'smooth');
  b.box(0.07, 0.07, 0.01, '#ffe49c', 0.23, 0.25, -0.12, {}, 'smooth');
  b.box(0.3, 0.03, 0.1, c.roof, 0.18, 0.39, -0.14, { rx: 0.2 }, 'rough');
  b.glowBox(0.05, 0.06, 0.05, '#ffc870', 5, -0.06, 0.71, 0);
  b.light(-0.06, 0.76, 0.08, '#ffd28a', 1.2);
}

function planter(b, c) {
  b.box(0.6, 0.07, 0.6, shade(c.stone, 0.92), 0, 0, 0, {}, 'rough');
  b.box(0.5, 0.18, 0.5, shade(c.stone, 1.12), 0, 0.07, 0, {}, 'rough');
  b.box(0.56, 0.05, 0.56, shade(c.stone, 1.18), 0, 0.25, 0, {}, 'rough');
  b.box(0.42, 0.03, 0.42, '#5c3e28', 0, 0.28, 0, {}, 'rough');
  // sculpted 3-tier botanical shrub (purely geometric plant!)
  b.cyl(0.03, 0.04, 0.2, WOOD_D, 0, 0.3, 0);
  b.ball(0.16, LEAF2, 0, 0.45, 0, { sy: 0.85 }, 'leaf', 1);
  b.ball(0.12, LEAF, 0, 0.63, 0, { sy: 0.9 }, 'leaf', 1);
  b.ball(0.075, '#6ec45a', 0, 0.77, 0, {}, 'leaf', 1);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.78;
    b.ball(0.038, ['#ff7aa8', '#ffd23d', '#b58cff', '#ffffff'][k], Math.cos(a) * 0.18, 0.32, Math.sin(a) * 0.18, {}, 'smooth', 0);
  }
}

function campfire(b, c) {
  b.cyl(0.44, 0.46, 0.03, '#6e6456', 0, 0, 0, {}, 'rough', 12);
  // ring of 8 river stones
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    b.ball(0.065, k % 2 ? '#8d909b' : '#747882', Math.cos(a) * 0.2, 0.055, Math.sin(a) * 0.2, { sy: 0.65 }, 'rough', 0);
  }
  // crossed firewood logs
  for (let k = 0; k < 3; k++) b.cyl(0.028, 0.03, 0.26, '#5a3a24', 0, 0.05, 0, { rx: Math.PI / 2, ry: k * 1.05 }, 'rough', 6);
  // glowing embers & flame cone (always lit!)
  b.glowBall(0.09, '#ff7a28', 6.5, 0, 0.09, 0, '#ff6820', true);
  b.add('glow|#ffd24a|7.5|#ffaa28|1', new THREE.ConeGeometry(0.07, 0.18, 6).translate(0, 0.09, 0), '#ffffff', { y: 0.1 });
  // 2 rustic log benches
  for (const [x, z, ry] of [[0, 0.36, 0], [0.36, 0, Math.PI / 2]]) b.cyl(0.055, 0.055, 0.36, WOOD, x, 0.065, z, { rz: Math.PI / 2, ry }, 'rough', 7);
  b.smoke.push(new THREE.Vector3(0, 0.3, 0));
  b.light(0, 0.35, 0, '#ff9038', 2.4);
}

function cypress(b, c) {
  b.cyl(0.4, 0.42, 0.04, c.stone, 0, 0, 0, {}, 'rough', 10);
  b.cyl(0.34, 0.34, 0.025, '#68a452', 0, 0.04, 0, {}, 'leaf', 10);
  // trio of slender ornamental cypress trees
  for (const [x, z, h, r, col] of [[-0.08, -0.06, 0.88, 0.13, '#2d6a48'], [0.14, 0.04, 0.68, 0.11, '#3b7e54'], [-0.12, 0.16, 0.54, 0.095, '#4c945c']]) {
    b.cyl(0.025, 0.035, 0.16, WOOD_D, x, 0.06, z);
    b.cone(r, h, col, x, 0.18, z, {}, 'leaf', 8);
  }
  b.ball(0.045, '#b58cff', 0.16, 0.1, -0.14, {}, 'smooth', 0);
}

function gardenLamp(b, c) {
  b.cyl(0.24, 0.28, 0.05, shade(c.stone, 0.9), 0, 0, 0, {}, 'rough', 8);
  b.cyl(0.07, 0.1, 0.28, shade(c.stone, 1.08), 0, 0.05, 0, {}, 'rough', 6);
  b.box(0.22, 0.04, 0.22, c.stone, 0, 0.33, 0, {}, 'rough');
  // lantern firebox with 4 corner stone mullions
  b.glowBox(0.11, 0.13, 0.11, '#ffd078', 7, 0, 0.37, 0, {}, '#584e42');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.024, 0.14, 0.024, c.stone, sx * 0.065, 0.37, sz * 0.065);
  // pagoda stone roof cap
  b.cone(0.22, 0.12, shade(c.stone, 1.12), 0, 0.51, 0, { ry: Math.PI / 4 }, 'rough', 4);
  b.ball(0.035, shade(c.stone, 1.2), 0, 0.64, 0, {}, 'rough', 0);
  b.light(0, 0.48, 0, '#ffd078', 2.0);
}

function picnic(b, c) {
  b.box(0.92, 0.035, 0.92, '#78be5e', 0, 0, 0, {}, 'leaf');
  // wooden picnic table & side benches
  b.box(0.5, 0.035, 0.28, WOOD, 0, 0.19, 0.04);
  b.box(0.24, 0.042, 0.3, '#f4efe6', 0, 0.195, 0.04, {}, 'smooth');
  b.box(0.24, 0.044, 0.1, '#d84a42', 0, 0.196, 0.04, {}, 'smooth');
  for (const sx of [-1, 1]) {
    b.box(0.03, 0.18, 0.04, WOOD_D, sx * 0.18, 0.03, 0.04);
    b.box(0.46, 0.03, 0.1, WOOD, 0, 0.11, 0.04 + sx * 0.24);
    b.box(0.03, 0.1, 0.08, WOOD_D, -0.16, 0.03, 0.04 + sx * 0.24);
    b.box(0.03, 0.1, 0.08, WOOD_D, 0.16, 0.03, 0.04 + sx * 0.24);
  }
  // sun umbrella & woven basket
  b.cyl(0.016, 0.018, 0.62, WOOD_D, 0.08, 0.035, 0.04);
  b.cone(0.32, 0.12, '#e89038', 0.08, 0.6, 0.04, {}, 'smooth', 8);
  b.box(0.11, 0.08, 0.09, '#c89a5a', -0.16, 0.23, 0.04, {}, 'rough');
}

function lanternPost(b, c) {
  b.box(0.24, 0.06, 0.24, c.stone, 0, 0, 0, {}, 'rough');
  b.cyl(0.03, 0.04, 0.9, WOOD_D, 0, 0.06, 0, {}, 'solid', 6);
  // curved crossbeam holding twin warm lanterns
  b.box(0.62, 0.035, 0.035, WOOD_D, 0, 0.9, 0);
  b.box(0.16, 0.03, 0.03, WOOD, 0, 0.96, 0);
  for (const [sx, col] of [[-1, '#ffcf70'], [1, '#ff8e6a']]) {
    const sw = new THREE.Group();
    sw.add(partMesh(new THREE.BoxGeometry(0.01, 0.14, 0.01).translate(0, -0.07, 0), DARK));
    const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.12, 8), mats.glow(col, 6.5, '#d89860', false));
    bulb.position.set(0, -0.18, 0);
    sw.add(bulb);
    sw.add(partMesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 8).translate(0, -0.11, 0), DARK));
    sw.add(partMesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 8).translate(0, -0.25, 0), DARK));
    sw.position.set(sx * 0.26, 0.9, 0);
    sw.userData.swing = sx < 0 ? 1 : 2;
    b.part(sw);
  }
  b.light(0, 0.76, 0, '#ffbe6b', 2.4);
}

function flowerCart(b, c) {
  // wooden wheeled vendor cart overflowing with blossoms under a striped canopy
  b.box(0.54, 0.12, 0.34, WOOD, 0, 0.14, 0);
  // cart wheels & handles
  for (const sx of [-1, 1]) {
    b.cyl(0.11, 0.11, 0.03, WOOD_D, sx * 0.16, 0.11, 0.2, { rx: Math.PI / 2 }, 'solid', 10);
    b.cyl(0.11, 0.11, 0.03, WOOD_D, sx * 0.16, 0.11, -0.2, { rx: Math.PI / 2 }, 'solid', 10);
    b.box(0.2, 0.025, 0.025, WOOD_D, -0.36, 0.18, sx * 0.12);
  }
  // colorful flower mound inside cart
  const cols = ['#ff7aa8', '#ffd23d', '#b58cff', '#ff6454', '#7fd8ff', '#ffffff'];
  for (let k = 0; k < 6; k++) b.ball(0.068, cols[k], -0.18 + (k % 3) * 0.18, 0.28 + (k % 2) * 0.03, -0.07 + Math.floor(k / 3) * 0.14, {}, 'smooth', 0);
  // striped canopy on 4 slender posts
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.022, 0.36, 0.022, WOOD_D, sx * 0.24, 0.24, sz * 0.14);
  for (let k = 0; k < 5; k++) b.box(0.12, 0.03, 0.44, k % 2 ? '#f4f1ea' : '#e8688c', -0.24 + k * 0.12, 0.62, 0, {}, 'smooth');
  b.glowBall(0.035, '#ffe09a', 5, 0.26, 0.56, 0.16);
  b.light(0.26, 0.58, 0.16, '#ffe09a', 1.3);
}

function flowerArch(b, c) {
  // walkable garden archway draped in blossoms & fairy lights (leaves center wide open for roads!)
  for (const sx of [-1, 1]) {
    b.box(0.16, 0.06, 0.2, c.stone, sx * 0.4, 0, 0, {}, 'rough');
    b.box(0.07, 0.78, 0.07, WOOD, sx * 0.4, 0.06, -0.06);
    b.box(0.07, 0.78, 0.07, WOOD, sx * 0.4, 0.06, 0.06);
    for (let k = 0; k < 4; k++) b.box(0.03, 0.025, 0.14, WOOD_D, sx * 0.4, 0.22 + k * 0.16, 0);
  }
  // overhead curved/gabled beam
  b.box(0.92, 0.06, 0.22, WOOD, 0, 0.84, 0);
  b.box(0.68, 0.06, 0.2, WOOD, 0, 0.9, 0);
  // lush climbing vines & blossoms
  for (let k = 0; k < 9; k++) {
    const t = k / 8;
    const x = -0.42 + t * 0.84;
    const y = 0.88 + Math.sin(t * Math.PI) * 0.12;
    b.ball(0.08, k % 2 ? LEAF : LEAF2, x, y, (k % 2 ? 0.06 : -0.06), {}, 'leaf', 0);
    b.ball(0.042, ['#ff8fb1', '#ffd23d', '#ffffff', '#e8a0ff'][k % 4], x, y + 0.04, (k % 2 ? 0.11 : -0.11), {}, 'smooth', 0);
  }
  for (const sx of [-1, 1]) b.glowBall(0.038, '#ffe08a', 6, sx * 0.32, 0.79, 0);
  b.light(0, 0.82, 0, '#ffe09a', 1.8);
}

function cherryTree(b, c) {
  b.cyl(0.36, 0.4, 0.03, '#7ac062', 0, 0, 0, {}, 'leaf', 10);
  // sculpted trunk + forks
  b.cyl(0.06, 0.09, 0.56, '#5c3c2e', 0, 0.03, 0, {}, 'rough', 7);
  b.cyl(0.035, 0.05, 0.28, '#5c3c2e', 0.12, 0.44, 0.06, { rz: -0.55 }, 'rough', 6);
  b.cyl(0.035, 0.05, 0.26, '#5c3c2e', -0.12, 0.46, -0.06, { rz: 0.5 }, 'rough', 6);
  // lush sakura-pink & cream blossom cloud
  const puffs = [
    [0, 0.86, 0, 0.27, '#f8a8c8'], [-0.22, 0.72, 0.08, 0.21, '#f490b8'], [0.23, 0.74, -0.06, 0.22, '#fcc2d8'],
    [0.06, 0.72, 0.22, 0.19, '#f69cc0'], [-0.08, 0.74, -0.22, 0.2, '#ffd8e8'],
  ];
  for (const [x, y, z, r, col] of puffs) b.ball(r, col, x, y, z, { sy: 0.82 }, 'smooth', 1);
  // fallen pink petals on grass
  for (const [x, z] of [[0.22, 0.22], [-0.24, 0.16], [0.12, -0.24], [-0.18, -0.2]]) b.box(0.07, 0.012, 0.05, '#f8b4d0', x, 0.032, z, { ry: x * 4 }, 'smooth');
  // warm branch lantern
  b.glowBall(0.042, '#ffd278', 6, 0.24, 0.54, 0.14);
  b.light(0.24, 0.54, 0.14, '#ffd28a', 1.6);
}

function pergola(b, c) {
  // walkable slatted cedar pergola covered in hanging vines & wisteria blossoms (fits over roads!)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.box(0.11, 0.07, 0.11, c.stone, sx * 0.4, 0, sz * 0.4, {}, 'rough');
    b.box(0.065, 0.76, 0.065, WOOD_D, sx * 0.4, 0.07, sz * 0.4);
  }
  for (const sz of [-1, 1]) b.box(0.92, 0.055, 0.06, WOOD, 0, 0.83, sz * 0.4);
  for (let k = 0; k < 5; k++) b.box(0.045, 0.04, 0.92, WOOD, -0.36 + k * 0.18, 0.885, 0);
  // trailing foliage & hanging wisteria clusters on top
  for (let k = 0; k < 8; k++) {
    const x = -0.34 + (k % 4) * 0.22, z = k < 4 ? -0.24 : 0.24;
    b.ball(0.09, k % 2 ? LEAF : LEAF2, x, 0.94, z, { sy: 0.65 }, 'leaf', 0);
    if (k % 2 === 0) b.cone(0.045, 0.14, '#b892f0', x, 0.72, z, { rx: Math.PI }, 'smooth', 6);
  }
  for (const sx of [-1, 1]) b.glowBall(0.038, '#ffe09a', 5.5, sx * 0.4, 0.78, 0.4);
  b.light(0, 0.8, 0, '#ffe09a', 1.8);
}

function koiPond(b, c) {
  // hollow stone-rimmed garden pond (zero z-fighting!), floating lily pads, lotus & lantern
  b.box(0.92, 0.035, 0.92, '#6eb156', 0, 0, 0, {}, 'leaf');
  // stone boulder perimeter rim up to y = 0.16
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    b.ball(0.095 + (k % 2) * 0.02, k % 2 ? '#8c909a' : '#787c86', Math.cos(a) * 0.37, 0.09, Math.sin(a) * 0.37, { sy: 0.72 }, 'rough', 0);
  }
  // recessed sparkling water basin inside rim
  const w = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.05, 14), mats.water());
  w.position.set(0, 0.085, 0);
  w.castShadow = false;
  w.receiveShadow = true;
  b.part(w);
  // lily pads & lotus blooms floating cleanly above water (y = 0.118)
  for (const [x, z, r] of [[-0.14, -0.08, 0.08], [0.12, 0.12, 0.075], [-0.04, 0.18, 0.06], [0.16, -0.14, 0.07]]) {
    b.cyl(r, r, 0.014, '#4ca64e', x, 0.114, z, {}, 'leaf', 8);
  }
  b.ball(0.042, '#ff8eb8', -0.14, 0.145, -0.08, { sy: 0.7 }, 'smooth', 0);
  b.ball(0.036, '#ffd2e4', 0.12, 0.142, 0.12, { sy: 0.7 }, 'smooth', 0);
  // miniature stone garden lantern beside pond
  b.cyl(0.045, 0.055, 0.18, '#969aa4', -0.34, 0.04, -0.34, {}, 'rough', 6);
  b.glowBox(0.065, 0.07, 0.065, '#ffd078', 6, -0.34, 0.22, -0.34);
  b.cone(0.09, 0.06, '#8c909a', -0.34, 0.29, -0.34, { ry: Math.PI / 4 }, 'rough', 4);
  b.light(-0.34, 0.32, -0.34, '#ffd078', 1.6);
}

function plazaSquare(b, c) {
  // walkable 2x2 patterned cobblestone & terracotta town square with compass medallion & 4 corner lamps
  b.box(1.94, 0.035, 1.94, '#b8b6ae', 0, 0, 0, {}, 'rough');
  // 4 terracotta quadrant inlays cleanly above base (y = 0.035..0.048)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.box(0.68, 0.015, 0.68, '#d49a74', sx * 0.48, 0.035, sz * 0.48, {}, 'rough');
  }
  // central octagonal stone compass medallion
  b.cyl(0.46, 0.48, 0.02, '#e6e0d4', 0, 0.036, 0, {}, 'rough', 8);
  b.cyl(0.28, 0.28, 0.02, '#c8684c', 0, 0.048, 0, {}, 'smooth', 8);
  b.cyl(0.12, 0.12, 0.02, '#f0d27a', 0, 0.06, 0, {}, 'smooth', 8);
  // 4 corner lamp bollards
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.cyl(0.035, 0.045, 0.42, DARK, sx * 0.84, 0.035, sz * 0.84, {}, 'solid', 6);
    b.glowBall(0.05, '#ffe09a', 6, sx * 0.84, 0.48, sz * 0.84);
  }
  b.light(0.8, 0.55, 0.8, '#ffd88a', 1.8);
  b.light(-0.8, 0.55, -0.8, '#ffd88a', 1.8);
}

function zenGarden(b, c) {
  // walkable raked pale-gravel courtyard with smooth boulders, dwarf shrub & bamboo spout
  b.box(0.92, 0.05, 0.92, WOOD_D, 0, 0, 0);
  b.box(0.84, 0.03, 0.84, '#e6dfd0', 0, 0.042, 0, {}, 'rough');
  // subtle raised gravel rake lines
  for (let k = -3; k <= 3; k++) b.box(0.78, 0.01, 0.02, '#d8d0c0', 0, 0.072, k * 0.11, {}, 'rough');
  // sculptural natural boulder cluster & dwarf pine in back corner
  b.ball(0.14, '#7d828c', -0.22, 0.12, -0.22, { sy: 0.72 }, 'rough', 0);
  b.ball(0.095, '#9296a0', -0.08, 0.1, -0.26, { sy: 0.65 }, 'rough', 0);
  b.ball(0.11, '#3d7e52', 0.24, 0.15, -0.24, { sy: 0.75 }, 'leaf', 1);
  // bamboo water spout & tiny basin
  b.cyl(0.07, 0.075, 0.09, '#7a7e88', 0.24, 0.07, 0.22, {}, 'rough', 8);
  b.cyl(0.05, 0.05, 0.02, '#62c4e0', 0.24, 0.15, 0.22, {}, 'smooth', 8);
  b.cyl(0.015, 0.018, 0.18, '#7ca854', 0.34, 0.07, 0.22);
  b.cyl(0.012, 0.012, 0.12, '#7ca854', 0.3, 0.2, 0.22, { rz: 1.2 });
}

function sundial(b, c) {
  b.cyl(0.42, 0.46, 0.07, shade(c.stone, 0.95), 0, 0, 0, {}, 'rough', 8);
  b.cyl(0.32, 0.36, 0.06, shade(c.stone, 1.1), 0, 0.07, 0, {}, 'rough', 8);
  // fluted marble pedestal
  b.cyl(0.09, 0.12, 0.38, '#ece6da', 0, 0.13, 0, {}, 'smooth', 8);
  b.cyl(0.15, 0.13, 0.05, '#f4efe6', 0, 0.51, 0, {}, 'smooth', 10);
  // gleaming brass dial & triangular gnomon
  b.cyl(0.13, 0.13, 0.02, '#e2b33c', 0, 0.56, 0, {}, 'smooth', 12);
  b.prism(0.025, 0.16, 0.13, '#d4a02c', 0, 0.58, 0, { ry: Math.PI / 2 }, 'smooth');
  // 4 neat corner boxwood tufts
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.ball(0.075, LEAF2, sx * 0.34, 0.09, sz * 0.34, { sy: 0.8 }, 'leaf', 0);
  b.glowBox(0.04, 0.04, 0.04, '#ffe09a', 4.5, 0, 0.14, 0.24);
  b.light(0, 0.55, 0.2, '#ffe09a', 1.4);
}

function archGate(b, c) {
  // walkable 2x2 monumental town gateway spanning wide roads, with banners & wall lanterns!
  const stone = shade(c.stone, 1.05), trim = '#efe6d6';
  for (const sx of [-1, 1]) {
    // heavy masonry piers on far left & right (center x = -0.5..+0.5 completely clear!)
    b.box(0.42, 0.14, 0.62, shade(stone, 0.86), sx * 0.72, 0, 0, {}, 'rough');
    b.box(0.36, 0.82, 0.52, stone, sx * 0.72, 0.14, 0, {}, 'rough');
    b.box(0.42, 0.06, 0.58, trim, sx * 0.72, 0.96, 0);
    // wall lanterns facing the road
    b.glowBox(0.07, 0.09, 0.07, '#ffc870', 6.5, sx * 0.52, 0.64, 0.22);
    b.glowBox(0.07, 0.09, 0.07, '#ffc870', 6.5, sx * 0.52, 0.64, -0.22);
  }
  // overhead spanning bridge lintel & stepped cornice high above villagers (y = 0.92+)
  b.box(1.88, 0.26, 0.48, stone, 0, 0.92, 0, {}, 'rough');
  b.box(1.94, 0.07, 0.56, trim, 0, 1.18, 0);
  // battlements / finials & central keystone crest
  for (let k = 0; k < 5; k++) b.box(0.18, 0.14, 0.44, stone, -0.72 + k * 0.36, 1.25, 0, {}, 'rough');
  b.box(0.24, 0.24, 0.52, c.roof, 0, 0.96, 0, {}, 'smooth');
  b.box(0.12, 0.12, 0.54, '#ffd23d', 0, 1.02, 0, {}, 'smooth');
  // fluttering twin banners on top
  for (const sx of [-1, 1]) {
    b.cyl(0.015, 0.015, 0.44, DARK, sx * 0.72, 1.38, 0);
    b.part(flagPart(c.roof, sx * 0.72 + 0.015, 1.66, 0, 0.22, 0.12));
  }
  b.light(0, 0.85, 0.3, '#ffd08a', 2.4);
}

function pavilion(b, c, level) {
  // 2x2 tiered lakeside/park pavilion with carved railings, tea table, sweeping double roof & 4 eaves lanterns
  b.box(1.72, 0.14, 1.72, c.stone, 0, 0, 0, {}, 'rough');
  b.box(0.56, 0.07, 0.24, shade(c.stone, 1.12), 0, 0, 0.92, {}, 'rough');
  b.box(1.56, 0.04, 1.56, WOOD, 0, 0.14, 0);
  const pillarCol = c.roof === STYLE.desa.roof ? '#b84238' : c.roof;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.cyl(0.055, 0.06, 0.68, pillarCol, sx * 0.62, 0.18, sz * 0.62, {}, 'solid', 8);
    b.glowBall(0.048, '#ffd27a', 6, sx * 0.72, 0.78, sz * 0.72);
  }
  // railings on 3 sides (front open)
  b.box(1.24, 0.12, 0.04, WOOD_D, 0, 0.22, -0.62);
  for (const sx of [-1, 1]) b.box(0.04, 0.12, 1.24, WOOD_D, sx * 0.62, 0.22, 0);
  // sweeping double-tiered roof
  b.hip(1.96, 0.36, c.roof, 0, 0.86, 0, 'rough');
  b.box(1.0, 0.14, 1.0, c.wall, 0, 1.1, 0);
  b.hip(1.36, 0.34, shade(c.roof, 1.08), 0, 1.24, 0, 'rough');
  b.ball(0.065, '#ffd23d', 0, 1.6, 0, {}, 'smooth', 0);
  // cozy tea table inside
  b.cyl(0.24, 0.24, 0.04, WOOD_D, 0, 0.28, 0, {}, 'solid', 10);
  b.cyl(0.05, 0.06, 0.1, WOOD_D, 0, 0.18, 0);
  b.ball(0.04, '#f4efe6', 0, 0.35, 0, { sy: 0.8 }, 'smooth', 0);
  b.light(0, 0.65, 0, '#ffd898', 2.8);
}

// ---- Universal Grand Landmarks (+4, buildable on ANY island!)

function grandFountain(b, c) {
  // 2x2 triple-tiered illuminated marble centerpiece with recessed basin, 8 water arcs & corner floral urns
  const marble = '#ece7dc', marbleD = '#c8c2b6';
  b.box(1.94, 0.04, 1.94, marbleD, 0, 0, 0, {}, 'rough');
  // 4 corner pedestals with floral urns & uplights
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.box(0.26, 0.2, 0.26, marble, sx * 0.78, 0.04, sz * 0.78, {}, 'rough');
    b.cyl(0.09, 0.06, 0.12, '#d8c8a8', sx * 0.78, 0.24, sz * 0.78, {}, 'smooth', 8);
    b.ball(0.09, LEAF, sx * 0.78, 0.38, sz * 0.78, {}, 'leaf', 0);
    b.glowBall(0.04, '#ffe49e', 5.5, sx * 0.64, 0.14, sz * 0.64);
  }
  // hollow octagonal outer marble basin rim (12 segments, ZERO z-fighting!)
  const rimSegs = 12, rimR = 0.72;
  for (let k = 0; k < rimSegs; k++) {
    const a = (k / rimSegs) * Math.PI * 2;
    const x = Math.cos(a) * rimR, z = Math.sin(a) * rimR;
    b.box(0.4, 0.22, 0.12, marble, x, 0.04, z, { ry: -a + Math.PI / 2 }, 'rough');
    b.box(0.42, 0.04, 0.16, '#f6f2ea', x, 0.26, z, { ry: -a + Math.PI / 2 }, 'smooth');
  }
  // recessed lower water basin (y = 0.18, clearly below rim top y = 0.30!)
  const lowerWater = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 0.04, 16), mats.water());
  lowerWater.position.set(0, 0.19, 0);
  lowerWater.castShadow = false;
  lowerWater.receiveShadow = true;
  b.part(lowerWater);
  // central carved column, middle bowl (y = 0.56) & top bowl (y = 0.92)
  b.cyl(0.16, 0.22, 0.52, marble, 0, 0.04, 0, {}, 'smooth', 10);
  b.cyl(0.42, 0.2, 0.12, marble, 0, 0.52, 0, {}, 'smooth', 12);
  const midWater = new THREE.Mesh(new THREE.CylinderGeometry(0.37, 0.37, 0.02, 12), mats.water());
  midWater.position.set(0, 0.65, 0);
  midWater.castShadow = false;
  b.part(midWater);
  b.cyl(0.09, 0.12, 0.34, marble, 0, 0.64, 0, {}, 'smooth', 10);
  b.cyl(0.24, 0.11, 0.1, '#f4efe6', 0, 0.94, 0, {}, 'smooth', 10);
  // animated central jet plume
  const plume = new THREE.Group();
  plume.position.set(0, 1.04, 0);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.055, 0.28, 8), mats.waterFoam());
  stem.position.y = 0.14;
  stem.castShadow = false;
  const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.09, 1), mats.waterFoam());
  crown.position.y = 0.3;
  crown.scale.set(1.2, 0.65, 1.2);
  crown.castShadow = false;
  plume.add(stem, crown);
  plume.userData.bob = 1;
  b.part(plume);
  // 8 arcing streams from middle bowl into lower basin
  const arcs = new THREE.Group();
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const arc = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.025, 0.52, 5), mats.water());
    arc.position.set(Math.cos(a) * 0.45, 0.44, Math.sin(a) * 0.45);
    arc.rotation.y = -a;
    arc.rotation.z = 0.3;
    arc.castShadow = false;
    arcs.add(arc);
  }
  arcs.userData.fountainArcs = 1;
  b.part(arcs);
  // animated water ripples strictly inside the lower basin
  const rippleGeo = new THREE.PlaneGeometry(1.24, 1.24);
  rippleGeo.rotateX(-Math.PI / 2);
  const ripple = new THREE.Mesh(rippleGeo, mats.fountainRipple());
  ripple.position.set(0, 0.214, 0);
  ripple.renderOrder = 3;
  ripple.castShadow = false;
  ripple.receiveShadow = false;
  ripple.userData.noMirror = true;
  b.part(ripple);
  b.light(0, 0.85, 0, '#ffe8b4', 2.4);
}

function conservatory(b, c) {
  // 2x2 grand Victorian Botanical Dome with white iron ribs, glass dome, lush exotic canopy & warm night glow
  const stone = '#e6e0d4', iron = '#f4f6fa', glass = '#b2e6f8';
  b.box(1.92, 0.06, 1.92, stone, 0, 0, 0, {}, 'rough');
  // stepped stone plinth & front stairs
  b.cyl(0.84, 0.88, 0.14, '#dcd5c6', 0, 0.06, 0, {}, 'rough', 12);
  b.box(0.64, 0.08, 0.34, stone, 0, 0.06, 0.82, {}, 'rough');
  // lower white-iron & glass rotunda drum
  b.cyl(0.76, 0.78, 0.44, glass, 0, 0.2, 0, {}, 'smooth', 14);
  // soaring ribbed botanical glass dome
  b.dome(0.76, '#c4eefc', 0, 0.64, 0, { sy: 0.92 }, 'smooth', 16);
  // proud white iron vertical columns, warm glowing glass panes & dome ribs
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    b.box(0.045, 0.46, 0.045, iron, Math.cos(a) * 0.78, 0.2, Math.sin(a) * 0.78);
    b.box(0.04, 0.56, 0.04, iron, Math.cos(a) * 0.56, 0.64, Math.sin(a) * 0.56, { ry: -a, rz: 0.68 });
    // warm golden glass bay windows glowing at night + lush botanical perimeter planters
    const pa = a + Math.PI / 8;
    b.glowBox(0.32, 0.3, 0.03, '#ffe49e', 4.0, Math.cos(pa) * 0.76, 0.26, Math.sin(pa) * 0.76, { ry: -pa + Math.PI / 2 }, '#9ad8f0');
    if (k % 2 === 0 && Math.sin(pa) < 0.75) {
      b.ball(0.11, LEAF, Math.cos(pa) * 0.86, 0.22, Math.sin(pa) * 0.86, { sy: 0.8 }, 'leaf', 0);
      b.ball(0.045, k % 4 === 0 ? '#ff8fb1' : '#ffd23d', Math.cos(pa) * 0.9, 0.28, Math.sin(pa) * 0.9, {}, 'smooth', 0);
    }
  }
  b.cyl(0.8, 0.8, 0.05, iron, 0, 0.62, 0, {}, 'smooth', 16);
  // ornate lantern cupola & golden spire finial
  b.cyl(0.22, 0.24, 0.18, iron, 0, 1.32, 0, {}, 'smooth', 10);
  b.glowBox(0.24, 0.12, 0.24, '#ffe49e', 5, 0, 1.35, 0, {}, '#9edcf4');
  b.cone(0.26, 0.24, '#4e9682', 0, 1.5, 0, {}, 'smooth', 10);
  b.ball(0.05, '#ffd23d', 0, 1.76, 0, {}, 'smooth', 0);
  // arched entrance porch & lush garden palms flanking entrance
  b.box(0.46, 0.44, 0.28, iron, 0, 0.2, 0.74);
  b.glowBox(0.32, 0.36, 0.04, '#ffe5a4', 4.5, 0, 0.22, 0.89, {}, '#80c8e8');
  for (const sx of [-1, 1]) {
    b.cyl(0.07, 0.06, 0.14, '#c8724e', sx * 0.52, 0.06, 0.78, {}, 'rough', 8);
    b.ball(0.13, LEAF, sx * 0.52, 0.28, 0.78, {}, 'leaf', 1);
  }
  b.light(0, 0.9, 0.2, '#ffe8b0', 3.0);
}

function stoneAqueduct(b, c) {
  // 2x2 walkable monumental stone spring aqueduct with overhead recessed sparkling water channel!
  const stone = '#dcd5c6', stoneD = '#b8b0a0';
  // 4 sturdy dressed-stone piers leaving wide walkable central road channel (x = -0.5..+0.5 clear!)
  for (const sx of [-1, 1]) {
    b.box(0.44, 0.16, 0.58, stoneD, sx * 0.72, 0, 0, {}, 'rough');
    b.box(0.38, 0.98, 0.48, stone, sx * 0.72, 0.16, 0, {}, 'rough');
    b.box(0.44, 0.07, 0.54, '#ece6da', sx * 0.72, 1.14, 0);
    // curved arch haunches framing the tall central opening
    b.box(0.24, 0.2, 0.44, stone, sx * 0.44, 0.92, 0, { rz: sx * 0.45 }, 'rough');
    // warm pier wall torches
    b.glowBall(0.05, '#ffb85a', 6.5, sx * 0.5, 0.7, 0.24);
  }
  // upper aqueduct bridge deck + hollow side parapet walls holding sparkling water channel!
  b.box(1.94, 0.18, 0.54, stone, 0, 1.06, 0, {}, 'rough');
  for (const sz of [-1, 1]) b.box(1.94, 0.16, 0.09, '#ece6da', 0, 1.24, sz * 0.22, {}, 'rough');
  // gleaming spring water flowing along the recessed top channel (y = 1.26..1.34, inside walls y = 1.24..1.40)
  const stream = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.06, 0.34), mats.water());
  stream.position.set(0, 1.31, 0);
  stream.castShadow = false;
  stream.receiveShadow = true;
  b.part(stream);
  b.light(0, 0.95, 0.35, '#ffd088', 2.4);
}

function starlightSpire(b, c) {
  // 2x2 elevated marble & indigo terrace crowned with rotating brass astrolabe rings & floating crystal beacon
  const marble = '#efeae0', indigo = '#344678', gold = '#e8be4a';
  b.cyl(0.92, 0.96, 0.12, '#d4cec2', 0, 0, 0, {}, 'rough', 12);
  b.cyl(0.76, 0.8, 0.12, marble, 0, 0.12, 0, {}, 'rough', 12);
  b.cyl(0.62, 0.62, 0.03, indigo, 0, 0.24, 0, {}, 'smooth', 12);
  // front marble stairs
  b.box(0.5, 0.12, 0.28, marble, 0, 0, 0.84, {}, 'rough');
  // 6 slender marble colonnade pillars
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.52;
    b.cyl(0.045, 0.05, 0.72, marble, Math.cos(a) * 0.56, 0.24, Math.sin(a) * 0.56, {}, 'smooth', 8);
    b.glowBall(0.038, '#9df0ff', 5.5, Math.cos(a) * 0.56, 1.0, Math.sin(a) * 0.56);
  }
  // arched ring cornice above pillars
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    b.box(0.62, 0.07, 0.09, marble, Math.cos(a) * 0.49, 0.96, Math.sin(a) * 0.49, { ry: -a + Math.PI / 2 }, 'smooth');
  }
  // central dais + slowly rotating brass celestial rings (strictly astronomical/architectural!)
  b.cyl(0.18, 0.24, 0.26, marble, 0, 0.26, 0, {}, 'smooth', 8);
  const rings = new THREE.Group();
  rings.position.set(0, 1.28, 0);
  const r1 = partMesh(new THREE.TorusGeometry(0.36, 0.024, 6, 20), gold, mats.smooth());
  const r2 = partMesh(new THREE.TorusGeometry(0.28, 0.02, 6, 18), '#f5d97a', mats.smooth());
  r2.rotation.x = Math.PI / 2.4;
  r2.rotation.z = 0.4;
  rings.add(r1, r2);
  rings.userData.spin = 'y';
  b.part(rings);
  // floating glowing cyan-gold starlight crystal core
  const core = new THREE.Group();
  const crys = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), mats.glow('#8af8ff', 6.5, '#78c8e8', true));
  core.add(crys);
  core.position.set(0, 1.28, 0);
  core.userData.float = 1;
  b.part(core);
  b.light(0, 1.3, 0, '#9be8ff', 3.2);
}

const BUILDERS = {
  balai, vila, apartemen, ladang, penebang, tambang, nelayan, bijih, pasir, kristal, kincir, gudang, bengkel, pasar, kedai, toko,
  sumur, taman, lampu, pohon: pohonHias, bunga, bangku, airmancur, monumen, lumbung, rumahpohon: rumahPohon, observatorium, obelisk,
  menarajam: menaraJam, pohonkehidupan: pohonKehidupan,
  peternakan, kebun, penggergajian, tungku, kaca, klinik, sekolah, perpustakaan, taman_bermain: tamanBermain, panggung, menara_air: menaraAir,
  pemadam, roti, lab, pelabuhan, bank, museum, seawall, terracewall, windbreak, scout, guard,
  // v1.4 Grand Architect (+44!)
  pondok, townhouse, rowhouse, boathouse, courtyard, manor,
  berryfarm, apiary, herbgarden, dairy, greenhouse, carpenter, foundry,
  teahouse, florist, postoffice, bookshop, inn, bathhouse, clockpavilion,
  hedge, fence_wood: fenceWood, stone_wall: stoneWall, signpost, planter, campfire, cypress,
  garden_lamp: gardenLamp, picnic, lantern_post: lanternPost, flower_cart: flowerCart, flower_arch: flowerArch,
  cherry_tree: cherryTree, pergola, koi_pond: koiPond, plaza_square: plazaSquare, zen_garden: zenGarden,
  sundial, arch_gate: archGate, pavilion,
  grand_fountain: grandFountain, conservatory, stone_aqueduct: stoneAqueduct, starlight_spire: starlightSpire,
};

/**
 * Build the mesh for a building record. Returns a group (local origin = footprint centre, base y = 0)
 * with userData.lights, userData.smoke and animated parts.
 */
export function buildingModel(rec, biome) {
  const b = new Builder();
  const c = colorsFor(biome, rec.paint || 0);
  const level = rec.level || 1;
  const rand = rng(rec.id * 977 + 13);
  if (rec.type === 'rumah') (HOUSE[biome] || houseCottage)(b, c, level);
  else if (rec.type === 'mercusuar') lighthouseInto(b, c, level);
  else (BUILDERS[rec.type] || sumur)(b, c, level, biome, rand);
  const g = b.build();
  if (rec.type === 'mercusuar') g.add(b._beam);
  return g;
}

function lighthouseInto(b, c, level) {
  const h = 1.7, r = 0.26;
  b.cyl(0.36, 0.38, 0.08, c.stone, 0, 0, 0, {}, 'rough', 10);
  const seg = 6;
  for (let k = 0; k < seg; k++) {
    const t0 = k / seg, t1 = (k + 1) / seg;
    b.cyl(r * (1 - t1 * 0.28), r * (1 - t0 * 0.28), h / seg, k % 2 ? '#c8433a' : '#f2efe8', 0, 0.08 + t0 * h, 0, {}, 'solid', 12);
  }
  b.cyl(r * 0.95, r * 0.95, 0.05, DARK, 0, 0.08 + h, 0, {}, 'solid', 12);
  b.glowBox(0.26, 0.22, 0.26, '#ffe08a', 8, 0, 0.13 + h, 0, {}, '#59627a');
  b.cone(r * 0.75, 0.22, '#c8433a', 0, 0.35 + h, 0, {}, 'smooth', 8);
  b.light(0, 0.25 + h, 0, '#ffe08a', 4);
  const L = 5;
  const parts = [];
  for (const s of [1, -1]) {
    const g = new THREE.ConeGeometry(0.45, L, 16, 1, true);
    g.translate(0, -L / 2, 0);
    g.rotateZ((s * Math.PI) / 2);
    g.deleteAttribute('uv');
    parts.push(g);
  }
  const beamMat = fxMaterial({
    vertexShader: /* glsl */`
      uniform float uLen;
      varying float vD;
      void main() { vD = abs(position.x) / uLen; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uLamps;
      uniform vec3 uColor;
      varying float vD;
      void main() { gl_FragColor = vec4(uColor * 2.0, uLamps * (1.0 - vD) * (1.0 - vD) * 0.28); gNormal = vec4(0.0); }`,
    uniforms: { uLen: { value: L }, uLamps: shared.uLamps, uColor: { value: new THREE.Color('#ffe08a') } },
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(mergeGeometries(parts, false), beamMat);
  beam.position.y = 0.24 + h;
  beam.frustumCulled = false;
  beam.userData.spin = 'y';
  beam.userData.noMirror = true;
  b._beam = beam;
}

// ---------------------------------------------------------------- nature node geometry

/** One merged geometry per node kind and variant, for instancing. */
const NODE_GEO = {};
export function nodeGeometry(kind, v) {
  const key = `${kind}:${v}`;
  if (NODE_GEO[key]) return NODE_GEO[key];
  const rand = rng(31 + v * 101 + kind.length * 7);
  const b = new Builder();
  switch (kind) {
    case 'tree':
    case 'pine':
    case 'palm':
    case 'cactus':
    case 'mushroom':
      treeParts(b, kind, rand, 0.95 + v * 0.15);
      break;
    case 'bush': {
      const g = bushGeometry(rand, { r: 0.24 + v * 0.03, blobs: 3, leaf: '#4d8f45' });
      b.add('leaf', g, '#4d8f45');
      for (let k = 0; k < 5; k++) b.ball(0.03, '#e94f4f', (rand() - 0.5) * 0.4, 0.22 + rand() * 0.15, (rand() - 0.5) * 0.4, {}, 'leaf', 0);
      break;
    }
    case 'rock': {
      const g = rockGeometry(rand, 0.28 + v * 0.06, '#8d909b');
      b.add('rough', g, v === 1 ? '#9a9da8' : '#8d909b', { y: 0.08 });
      const g2 = rockGeometry(rand, 0.14, '#7d808b');
      b.add('rough', g2, '#7d808b', { x: 0.22, y: 0.04, z: 0.12 });
      break;
    }
    case 'ore': {
      const g = rockGeometry(rand, 0.3, '#6a6e78');
      b.add('rough', g, '#6a6e78', { y: 0.1 });
      for (let k = 0; k < 4; k++) b.ball(0.05, k % 2 ? '#c97a4a' : '#e2a05a', (rand() - 0.5) * 0.3, 0.12 + rand() * 0.15, (rand() - 0.5) * 0.3, {}, 'solid', 0);
      break;
    }
    case 'dune': {
      b.dome(0.34, '#e8d3a0', 0, -0.02, 0, { sy: 0.45 }, 'rough');
      b.dome(0.18, '#efdcab', 0.2, -0.02, 0.15, { sy: 0.5 }, 'rough');
      break;
    }
    case 'crystal': {
      for (let k = 0; k < 4; k++) {
        const g = new THREE.OctahedronGeometry(0.1 + rand() * 0.06, 0);
        g.scale(0.7, 2.0, 0.7);
        b.add('glow|#7df9ff|4|#5aa8d8|1', g, '#ffffff', { x: (rand() - 0.5) * 0.3, y: 0.15, z: (rand() - 0.5) * 0.3, rz: (rand() - 0.5) * 0.6, rx: (rand() - 0.5) * 0.6 });
      }
      b.ball(0.12, '#8a7fc0', 0, 0.02, 0, {}, 'rough', 0);
      break;
    }
  }
  const out = [];
  for (const [bucket, geos] of b.parts) out.push({ bucket, geo: geos.length === 1 ? geos[0] : mergeGeometries(geos, false) });
  NODE_GEO[key] = out;
  return out;
}

export function materialFor(bucket) {
  if (bucket.startsWith('glow|')) {
    const [, color, power, day, always] = bucket.split('|');
    return mats.glow(color, +power, day, always === '1');
  }
  return (mats[bucket] || mats.solid)();
}

/** Dispose geometries under an object; shared materials are kept. */
export function disposeModel(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose?.();
    const m = o.material;
    if (m && !m.userData?.shared) (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
  });
}
