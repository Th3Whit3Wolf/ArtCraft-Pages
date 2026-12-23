// The 3D view: the model's GLB in three.js, with orbit controls, studio
// lighting (an environment map, so metals and glass look right) and a floor grid.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a2030);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(3, 6, 4);
    this.scene.add(sun, new THREE.HemisphereLight(0xdde6ff, 0x30343c, 0.5));

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    this.camera.position.set(4, 3, 5);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener("change", () => this.requestRender());

    this.grid = null;
    this.model = null;
    this.wireframe = false;
    this.showGrid = true;
    this.loader = new GLTFLoader();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const tick = () => { if (this.controls.update() || this.dirty) { this.dirty = false; this.renderer.render(this.scene, this.camera); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  requestRender() { this.dirty = true; }
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }
  /** Show a GLB. Keeps the camera unless `frame` (or the model's size changed a lot). */
  async load(bytes, { frame = false } = {}) {
    const gltf = await this.loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
    if (this.model) { this.scene.remove(this.model); dispose(this.model); }
    this.model = gltf.scene;
    this.scene.add(this.model);
    this.applyWireframe();
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3()).length() || 1;
    const changed = !this.lastSize || size > this.lastSize * 2.5 || size < this.lastSize / 2.5;
    this.lastSize = size;
    this.updateGrid(box, size);
    if (frame || changed) this.frame();
    this.requestRender();
  }
  clear() {
    if (this.model) { this.scene.remove(this.model); dispose(this.model); this.model = null; }
    this.requestRender();
  }
  updateGrid(box, size) {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    const step = Math.pow(10, Math.floor(Math.log10(size / 2)));
    const span = Math.ceil((size * 2) / step) * step;
    this.grid = new THREE.GridHelper(span, Math.round(span / step), 0x55607a, 0x2c3446);
    this.grid.position.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
  }
  frame() {
    if (!this.model) return;
    const box = new THREE.Box3().setFromObject(this.model);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;
    const dist = radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.1;
    const dir = new THREE.Vector3(1, 0.75, 1.25).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 100; this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.requestRender();
  }
  setWireframe(on) { this.wireframe = on; this.applyWireframe(); this.requestRender(); }
  setGrid(on) { this.showGrid = on; if (this.grid) this.grid.visible = on; this.requestRender(); }
  applyWireframe() {
    this.model?.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) m.wireframe = this.wireframe; });
  }
  snapshot() {
    this.renderer.render(this.scene, this.camera);
    return new Promise((r) => this.renderer.domElement.toBlob(r, "image/png"));
  }
}

function dispose(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material ?? [])) { for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose(); }
  });
}
