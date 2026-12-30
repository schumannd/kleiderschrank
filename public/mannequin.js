// A procedural mannequin and garment meshes that use the two-panel texture atlas.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

// Half of a tube through rings [y, centreX, radiusX, radiusZ]; `side` 1 is the front, -1 the back.
function half(rings, side, { top, bottom, from = 0, to = 1, plain = false }) {
  const segments = 20, position = [], uv = [], index = [];
  rings.forEach(([y, cx, rx, rz]) => {
    for (let i = 0; i <= segments; i++) {
      const angle = -Math.PI / 2 + Math.PI * i / segments;
      position.push(cx + rx * Math.sin(angle), y, side * rz * Math.cos(angle));
      const u = from + (to - from) * (Math.sin(angle) + 1) / 2;
      const atlas = plain || side < 0 ? 0.5 + 0.5 * (side < 0 ? 1 - u : u) : 0.5 * u;
      uv.push(atlas, 1 - Math.min(1, Math.max(0, (top - y) / (top - bottom))));
    }
  });
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < segments; i++) {
    const a = r * (segments + 1) + i, b = a + segments + 1;
    if (side > 0) index.push(a, b, a + 1, a + 1, b, b + 1);
    else index.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const tube = (rings, material, options) => {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(half(rings, 1, options), material), new THREE.Mesh(half(rings, -1, options), material));
  return group;
};

const TORSO = [[1.50, 0, .055, .055], [1.45, 0, .185, .085], [1.38, 0, .19, .105], [1.28, 0, .165, .115], [1.08, 0, .135, .095], [.96, 0, .17, .11], [.84, 0, .165, .10]];
const LEG = [[.90, .088, .085, .09], [.68, .092, .068, .072], [.50, .095, .052, .056], [.38, .097, .055, .06], [.09, .10, .036, .042]];
const ARM = [[0, 0, .055, .055], [-.29, 0, .04, .04], [-.60, 0, .028, .028]];

// Ring values at any height, so a garment can start and end anywhere.
function at(rings, y) {
  if (y >= rings[0][0]) return [y, ...rings[0].slice(1)];
  for (let i = 1; i < rings.length; i++) if (y >= rings[i][0]) {
    const [a, b] = [rings[i - 1], rings[i]], t = (a[0] - y) / (a[0] - b[0]);
    return [y, ...[1, 2, 3].map(k => a[k] + (b[k] - a[k]) * t)];
  }
  return [y, ...rings.at(-1).slice(1)];
}
const cut = (rings, top, bottom, grow = 0) =>
  [at(rings, top), ...rings.filter(r => r[0] < top && r[0] > bottom), at(rings, bottom)]
    .map(([y, x, rx, rz]) => [y, x, rx + grow, rz + grow]);

function arm(side, length, material, grow, options) {
  const rings = cut(ARM, 0, -length, grow);
  const mesh = tube(rings, material, { top: 0, bottom: -length, ...options });
  mesh.position.set(side * .205, 1.405, 0);
  mesh.rotation.z = side * .2;
  return mesh;
}

const HEMS = { short: .68, knee: .50, long: .09 };

function garment(item, material) {
  const group = new THREE.Group();
  const { category } = item;
  const sleeve = { none: 0, short: .24, long: .57 }[item.sleeve] ?? .24;
  if (category === 'top' || category === 'outer') {
    const grow = category === 'outer' ? .03 : .015, bottom = category === 'outer' ? .84 : .93;
    group.add(tube(cut(TORSO, 1.49, bottom, grow), material, { top: 1.49, bottom }));
    if (sleeve) for (const side of [-1, 1]) group.add(arm(side, sleeve, material, grow, { plain: true }));
  } else if (category === 'dress' || (category === 'bottom' && /rock|skirt/i.test(`${item.subcategory} ${item.name}`))) {
    const top = category === 'dress' ? 1.47 : 1.07, bottom = { short: .66, knee: .50, long: .14 }[item.length] ?? .50;
    const upper = cut(TORSO, top, .96, .012);
    const flare = [.8, bottom].map(y => [y, 0, .18 + (.96 - y) * .2, .12 + (.96 - y) * .15]).filter(r => r[0] >= bottom);
    group.add(tube([...upper, ...flare], material, { top, bottom }));
    if (category === 'dress' && sleeve) for (const side of [-1, 1]) group.add(arm(side, sleeve, material, .012, { plain: true }));
  } else if (category === 'bottom') {
    const bottom = HEMS[item.length] ?? HEMS.long, options = { top: 1.07, bottom };
    group.add(tube(cut(TORSO, 1.07, .84, .008), material, options));
    for (const side of [-1, 1]) {
      const rings = cut(LEG, .90, bottom, .01).map(([y, x, rx, rz]) => [y, side * x, rx, rz]);
      group.add(tube(rings, material, { ...options, from: side < 0 ? 0 : .5, to: side < 0 ? .5 : 1 }));
    }
  } else if (category === 'shoes') {
    for (const side of [-1, 1]) {
      const rings = [[.11, side * .1, .045, .06], [.07, side * .1, .06, .12], [.0, side * .1, .062, .13]];
      const shoe = tube(rings, material, { top: .11, bottom: 0, from: side < 0 ? 0 : .5, to: side < 0 ? .5 : 1 });
      shoe.position.z = .04;
      group.add(shoe);
    }
  } else if (category === 'hat') {
    const rings = [[1.83, 0, .02, .02], [1.81, 0, .075, .08], [1.76, 0, .108, .113], [1.72, 0, .112, .117], [1.715, 0, .16, .165]];
    group.add(tube(rings, material, { top: 1.83, bottom: 1.715, plain: true }));
  }
  return group;
}

function body() {
  const skin = new THREE.MeshStandardMaterial({ color: '#c9bfb2', roughness: .8 });
  const group = new THREE.Group();
  group.add(tube(TORSO, skin, { top: 1.5, bottom: .84 }));
  for (const side of [-1, 1]) {
    group.add(tube(LEG.map(([y, x, rx, rz]) => [y, side * x, rx, rz]), skin, { top: .9, bottom: .09 }));
    group.add(arm(side, .6, skin, -.004, {}));
    const foot = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), skin);
    foot.scale.set(.045, .04, .11); foot.position.set(side * .1, .045, .04);
    group.add(foot);
  }
  const head = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), skin);
  head.scale.set(.095, .12, .105); head.position.y = 1.68;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(.045, .05, .12, 16), skin);
  neck.position.y = 1.53;
  group.add(head, neck);
  return group;
}

export function createStage(container, textureUrl) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, .1, 20);
  camera.position.set(0, 1.05, 4);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, .93, 0);
  controls.enablePan = false; controls.minDistance = 1.4; controls.maxDistance = 6;
  controls.update();
  scene.add(new THREE.HemisphereLight('#ffffff', '#8a8277', 2.2));
  const sun = new THREE.DirectionalLight('#ffffff', 1.1);
  sun.position.set(1.5, 2, 3);
  scene.add(sun);
  const figure = new THREE.Group();
  figure.add(body());
  scene.add(figure);
  const worn = new THREE.Group();
  figure.add(worn);

  const render = () => renderer.render(scene, camera);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
  };
  controls.addEventListener('change', render);
  new ResizeObserver(resize).observe(container);
  const loader = new THREE.TextureLoader();
  let turn = 0;

  return {
    async dress(items) {
      const mine = ++turn;
      const meshes = await Promise.all(items.map(async item => {
        const map = await loader.loadAsync(textureUrl(item));
        map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
        const mesh = garment(item, new THREE.MeshStandardMaterial({ map, roughness: .9, side: THREE.DoubleSide }));
        mesh.name = item.name;
        return mesh;
      }));
      if (mine !== turn) return;
      worn.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
      worn.clear(); if (meshes.length) worn.add(...meshes); resize();
    },
    async exportGlb() {
      return new Blob([await new GLTFExporter().parseAsync(figure, { binary: true })], { type: 'model/gltf-binary' });
    }
  };
}
