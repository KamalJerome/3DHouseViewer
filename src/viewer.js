import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { buildScene, cutWalls } from './house.js';
import { boundsOf, clamp, inside } from './plan-geometry.js';
import { Walk } from './walk.js';

const directions = {
  exterior: [0.75, 0.58, 1],
  dollhouse: [0.60, 0.96, 0.74],
  plan: [0, 1, 0.0001],
  front: [0, 0.28, 1], left: [-1, 0.31, 0], back: [0, 0.31, -1], right: [1, 0.31, 0], top: [0, 1, 0.0001],
};

export class Viewer extends EventTarget {
  constructor(stage, house, joystick) {
    super();
    this.stage = stage;
    this.house = house;
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      throw new Error('3D needs WebGL 2. Enable hardware acceleration or try another browser.');
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.7));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.localClippingEnabled = true;
    this.clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);
    this.canvas = this.renderer.domElement;
    this.canvas.setAttribute('aria-label', 'Rendered house model');
    this.canvas.className = 'model-canvas';
    this.labelsRenderer = new CSS2DRenderer();
    this.labelsRenderer.domElement.className = 'scene-labels';
    stage.replaceChildren(this.canvas, this.labelsRenderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xc3d0d5);
    this.model = buildScene(house);
    for (const material of this.model.materials) {
      material.clippingPlanes = [this.clip];
      material.clipShadows = true;
    }
    this.scene.add(this.model.root);
    this.floor = 0;
    this.mode = 'exterior';
    this.selected = null;
    this.labels = true;
    this.furniture = true;
    this.rotate = false;
    this.setSun(15.5);
    const far = Math.max(180, this.model.span * 28 + this.model.height * 5);
    this.camera = new THREE.PerspectiveCamera(44, 1, 0.055, far);
    this.planCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.06, far);
    this.perspectiveOrbit = this.makeOrbit(this.camera);
    this.planOrbit = this.makeOrbit(this.planCamera);
    this.planOrbit.mouseButtons.LEFT = THREE.MOUSE.PAN;
    this.planOrbit.touches.ONE = THREE.TOUCH.PAN;
    this.planOrbit.enableRotate = false;
    this.planOrbit.minZoom = 0.38;
    this.planOrbit.maxZoom = 14;
    this.planOrbit.enabled = false;
    this.walk = new Walk(this, joystick);
    this.labelObjects = [];
    this.makeLabels();
    this.bind();
    this.onResize();
    this.setMode('exterior', { instant: true });
    this.previousFrame = performance.now();
    this.renderer.setAnimationLoop(time => this.frame(time));
  }

  get level() { return this.model.levels[this.floor]; }
  get activeCamera() { return this.mode === 'plan' ? this.planCamera : this.camera; }
  get activeOrbit() { return this.mode === 'plan' ? this.planOrbit : this.perspectiveOrbit; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  makeOrbit(camera) {
    const controls = new OrbitControls(camera, this.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.115;
    controls.minDistance = 0.6;
    controls.maxDistance = (this.model.span + this.model.height) * 6;
    controls.maxPolarAngle = Math.PI * 0.519;
    controls.autoRotateSpeed = 0.85;
    controls.addEventListener('start', () => { if (controls.enabled) this.transition = null; });
    return controls;
  }

  setSun(hour) {
    if (!this.sun) {
      this.sun = new THREE.DirectionalLight(0xffffff, 2.6);
      this.ambient = new THREE.HemisphereLight(0xe2f1ff, 0xaa9a82, 2.15);
      this.walkLight = new THREE.PointLight(0xffefcf, 1.9, 8, 1.8);
      this.walkLight.visible = false;
      const size = (this.model.span + this.model.height) * 0.9;
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048, 2048);
      const shadow = this.sun.shadow.camera;
      Object.assign(shadow, { left: -size, right: size, top: size, bottom: -size, far: size * 5, near: 0.5 });
      shadow.updateProjectionMatrix();
      this.sun.shadow.bias = -0.00035;
      this.sun.shadow.normalBias = 0.038;
      this.sun.target.position.set(this.model.cx, 0, this.model.cz);
      this.scene.add(this.sun, this.sun.target, this.ambient, this.walkLight);
      this.scene.fog = new THREE.Fog(this.scene.background, this.model.span * 5 + 10, this.model.span * 15 + 40);
    }
    const phase = (hour - 7) / 11.5, elevation = Math.sin(phase * Math.PI);
    const range = (this.model.span + this.model.height) * 1.5;
    const warm = 1 - elevation;
    this.sun.position.set(this.model.cx + Math.sin(phase * Math.PI) * range * -0.55, (0.15 + 0.96 * elevation) * range,
      this.model.cz + (phase * 2 - 1) * range);
    this.sun.color.setRGB(1, 0.99 - 0.26 * warm, 0.96 - 0.46 * warm);
    this.sun.intensity = 1.15 + elevation * 1.8;
    this.ambient.intensity = 1.20 + elevation * 0.67;
    this.scene.background.set(0xd2d7d5).lerp(new THREE.Color(0xb6cbd5), elevation);
    this.scene.fog.color.copy(this.scene.background);
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = true;
  }

  makeLabels() {
    this.model.levels.forEach((level, index) => level.rooms.forEach(room => {
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'scene-label';
      label.textContent = room.name;
      label.addEventListener('click', () => this.focusRoom(index, room));
      const object = new CSS2DObject(label);
      object.position.set(room.anchor[0], level.y + 0.28, room.anchor[1]);
      this.scene.add(object);
      this.labelObjects.push({ object, index, room });
    }));
  }

  syncVisibility() {
    for (const { object, index, room } of this.labelObjects) {
      object.visible = this.labels && this.mode !== 'walk' && (this.mode !== 'exterior' || Number.isFinite(this.cut)) &&
        this.floor === index && this.cut > this.level.y + 0.15;
      object.element.classList.toggle('selected', room === this.selected);
    }
    this.model.levels.forEach(level => {
      level.group.visible = level.y - 0.2 < this.cut;
      level.furnishing.visible = this.furniture;
    });
    this.walkLight.visible = this.mode === 'walk';
    this.perspectiveOrbit.enabled = this.mode !== 'walk' && this.mode !== 'plan';
    this.planOrbit.enabled = this.mode === 'plan';
    this.perspectiveOrbit.autoRotate = this.rotate && this.mode !== 'walk';
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = true;
  }

  bind() {
    this.events = new AbortController();
    this.observer = new ResizeObserver(() => this.onResize());
    this.observer.observe(this.stage);
    this.canvas.addEventListener('pointerdown', event => {
      if (event.button === 0) this.pickStart = [event.clientX, event.clientY];
    }, { signal: this.events.signal });
    this.canvas.addEventListener('pointerup', event => {
      const start = this.pickStart;
      this.pickStart = null;
      if (!start || this.mode === 'walk' || !Number.isFinite(this.cut) ||
        Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 6) return;
      const point = this.rayFromPointer(event).intersectPlane(
        new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.level.y), new THREE.Vector3());
      const room = point && this.level.rooms.find(area => inside([point.x, point.z], area.polygon));
      if (room) this.focusRoom(this.floor, room);
    }, { signal: this.events.signal });
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.emit('message', 'The graphics context was interrupted. Reopen the viewer if it does not recover.');
    }, { signal: this.events.signal });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.renderer.shadowMap.needsUpdate = true;
      this.dirty = true;
      this.emit('message', 'Graphics restored.');
    }, { signal: this.events.signal });
  }

  rayFromPointer(event, camera = this.activeCamera) {
    const rect = this.canvas.getBoundingClientRect();
    const point = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(point, camera);
    return raycaster.ray;
  }

  onResize() {
    const width = Math.max(1, this.stage.clientWidth), height = Math.max(1, this.stage.clientHeight);
    this.viewport = { width, height };
    this.renderer.setSize(width, height);
    this.labelsRenderer.setSize(width, height);
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    const halfHeight = this.model.span * (0.60 + (aspect < 1 ? (1 / aspect - 1) * 0.53 : 0));
    Object.assign(this.planCamera, { left: -halfHeight * aspect, right: halfHeight * aspect, top: halfHeight, bottom: -halfHeight });
    this.planCamera.updateProjectionMatrix();
    this.dirty = true;
  }

  setCut(height) {
    this.cut = height;
    this.clip.constant = Number.isFinite(height) ? height + 0.008 : this.model.height + 100;
    cutWalls(this.model.cuttable, height);
    this.syncVisibility();
    this.emit('cut', height);
  }

  defaultCut() {
    if (this.mode === 'exterior' || this.mode === 'walk') return Infinity;
    return this.level.y + Math.min(this.level.height * (this.mode === 'plan' ? 0.43 : 0.81), this.level.roof ? 1.08 : 2.35);
  }

  setMode(mode, { instant = false, room = null } = {}) {
    if (mode === 'walk') {
      if (!this.walk.start(this.floor, room ?? this.selected)) {
        this.emit('message', 'There is no clear space to walk on this level. Review the floor outline and walls.');
        return;
      }
      this.transition = null;
    } else this.walk.stop();
    this.mode = mode;
    this.camera.fov = mode === 'walk' ? 64 : 44;
    this.setCut(this.defaultCut());
    this.emit('mode', mode);
    this.onResize();
    if (mode !== 'walk') this.frameLevel({ instant });
    else this.emit('frame', this.heading());
  }

  setFloor(index, { frame = true } = {}) {
    if (!this.model.levels[index]) return;
    if (this.mode === 'walk' && !this.walk.start(index)) {
      this.emit('message', 'There is no clear space to walk on this level.');
      return;
    }
    this.floor = index;
    this.clearRoom();
    this.setCut(this.defaultCut());
    this.emit('floor', index);
    if (this.mode !== 'walk' && frame) this.frameLevel();
  }

  walkFloorChanged(index) {
    this.floor = index;
    this.clearRoom();
    this.emit('floor', index);
    this.syncVisibility();
  }

  clearRoom() {
    this.selected = null;
    this.syncVisibility();
    this.emit('room', null);
  }

  focusRoom(index, room) {
    if (!room) return;
    if (this.floor !== index) this.setFloor(index, { frame: false });
    if (this.floor !== index) return;
    if (this.mode === 'walk') this.walk.start(index, room);
    if (this.mode === 'exterior') this.setMode('dollhouse');
    this.selected = room;
    this.syncVisibility();
    this.emit('room', room);
    if (this.mode === 'walk') return;
    const { left, right, top, bottom } = boundsOf(room.polygon);
    const size = Math.max(right - left, bottom - top, 1.9);
    const focus = new THREE.Vector3(room.anchor[0], this.level.y + 0.2, room.anchor[1]);
    this.moveCamera(focus, directions[this.mode], this.fitDistance(size * 1.35), this.model.span / (size * 1.5));
  }

  fitDistance(size) {
    return (size / 2) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * (this.camera.aspect < 1 ? 0.88 / this.camera.aspect + 0.12 : 1);
  }

  fitVolume(bounds, low, high, target, direction) {
    const eye = new THREE.Vector3(...direction).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(eye).normalize();
    const up = new THREE.Vector3().crossVectors(eye, right);
    const height = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.84;
    const width = height * this.camera.aspect;
    let distance = 1;
    for (const x of [bounds.left, bounds.right]) for (const y of [low, high]) for (const z of [bounds.top, bounds.bottom]) {
      const delta = new THREE.Vector3(x, y, z).sub(target);
      distance = Math.max(distance, delta.dot(eye) + Math.max(Math.abs(delta.dot(right)) / width, Math.abs(delta.dot(up)) / height));
    }
    return distance;
  }

  frameLevel({ instant = false, direction = directions[this.mode] } = {}) {
    const level = this.level;
    const { left, right, top, bottom } = boundsOf(level.outline);
    const exterior = this.mode === 'exterior';
    const activeHeight = exterior ? this.model.height * 0.40 : level.y + 0.21;
    const focus = exterior ? new THREE.Vector3(this.model.cx, activeHeight, this.model.cz)
      : new THREE.Vector3((left + right) / 2, activeHeight, (top + bottom) / 2);
    const size = Math.max(right - left, bottom - top) * 1.38;
    const bounds = exterior ? this.model.bounds : { left, right, top, bottom };
    const distance = this.fitVolume(bounds, exterior ? -0.2 : level.y - 0.14,
      exterior ? this.model.height : Math.min(level.y + level.height, this.cut), focus, direction);
    this.moveCamera(focus, direction, distance, exterior ? 1 : this.model.span / (size * 0.89), instant);
  }

  moveCamera(target, direction, distance, zoom = 1, instant = false) {
    const camera = this.activeCamera, orbit = this.activeOrbit;
    const next = new THREE.Vector3(...direction).normalize().multiplyScalar(this.mode === 'plan' ? this.model.span + this.model.height + 4 : distance);
    const to = new THREE.Spherical().setFromVector3(next);
    const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
    const delta = to.theta - from.theta;
    if (Math.abs(delta) > Math.PI) to.theta -= Math.sign(delta) * 2 * Math.PI;
    const finalZoom = this.mode === 'plan' ? clamp(zoom, orbit.minZoom, orbit.maxZoom) : camera.zoom;
    if (instant || from.radius < 0.25) {
      orbit.target.copy(target);
      camera.position.copy(target).add(next);
      camera.zoom = finalZoom;
      camera.updateProjectionMatrix();
      orbit.update();
      this.transition = null;
    } else {
      this.transition = { camera, orbit, target, fromTarget: orbit.target.clone(), from, to,
        start: performance.now(), startZoom: camera.zoom, zoom: finalZoom };
    }
    this.dirty = true;
  }

  angle(name) {
    if (this.mode === 'walk') return;
    if (this.mode === 'plan' && !['top', 'reset'].includes(name)) this.setMode('dollhouse');
    this.frameLevel({ direction: name === 'reset' ? directions[this.mode] : directions[name] });
  }

  updateTransition(time) {
    if (!this.transition) return;
    const t = this.transition;
    const r = clamp((time - t.start) / 540, 0, 1), eased = 1 - (1 - r) ** 3;
    const lerp = (a, b) => a + (b - a) * eased;
    const spherical = new THREE.Spherical(lerp(t.from.radius, t.to.radius), lerp(t.from.phi, t.to.phi), lerp(t.from.theta, t.to.theta));
    t.orbit.target.lerpVectors(t.fromTarget, t.target, eased);
    t.camera.position.setFromSpherical(spherical).add(t.orbit.target);
    t.camera.zoom = lerp(t.startZoom, t.zoom);
    t.camera.updateProjectionMatrix();
    if (r === 1) this.transition = null;
    this.dirty = true;
  }

  heading() {
    const dir = this.activeCamera.getWorldDirection(new THREE.Vector3());
    const position = this.mode === 'walk' ? this.camera.position : this.activeOrbit.target;
    const room = this.level.rooms.find(item => inside([position.x, position.z], item.polygon));
    return { x: position.x, z: position.z, angle: Math.atan2(dir.x, -dir.z) * 180 / Math.PI, room };
  }

  frame(time) {
    const delta = Math.min(0.04, (time - this.previousFrame) / 1000);
    this.previousFrame = time;
    this.updateTransition(time);
    if (this.mode === 'walk') this.walk.update(delta);
    else this.dirty = this.activeOrbit.update(delta) || this.dirty;
    if (!this.dirty) return;
    this.dirty = false;
    if (this.walkLight.visible) this.walkLight.position.copy(this.camera.position).add(new THREE.Vector3(0, 0.18, 0));
    this.renderer.render(this.scene, this.activeCamera);
    this.labelsRenderer.render(this.scene, this.activeCamera);
    this.emit('frame', this.heading());
  }

  screenshot() {
    const scale = this.renderer.getPixelRatio();
    const { width, height } = this.viewport;
    this.renderer.setPixelRatio(Math.min(2.4, 4096 / Math.max(width, height)));
    this.renderer.setSize(width, height, false);
    this.renderer.render(this.scene, this.activeCamera);
    const url = this.canvas.toDataURL('image/png');
    this.renderer.setPixelRatio(scale);
    this.renderer.setSize(width, height, false);
    this.dirty = true;
    return url;
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.walk.dispose();
    this.events.abort();
    this.observer.disconnect();
    this.perspectiveOrbit.dispose();
    this.planOrbit.dispose();
    this.scene.traverse(object => object.geometry?.dispose());
    for (const material of this.model.materials) { material.map?.dispose(); material.dispose(); }
    this.sun.shadow.map?.dispose();
    this.renderer.dispose();
    this.stage.replaceChildren();
  }
}
