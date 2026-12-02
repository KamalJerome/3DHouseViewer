import * as THREE from 'three';
import { clamp, distance, inside, interpolate, projection, segmentDistance } from './plan-geometry.js';

const EYE = 1.63;
const RADIUS = 0.18;
const movementKeys = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);

export class Walk {
  constructor(viewer, joystick) {
    this.viewer = viewer;
    this.camera = viewer.camera;
    this.canvas = viewer.renderer.domElement;
    this.keys = new Set();
    this.joy = [0, 0];
    this.active = false;
    this.x = 0; this.z = 0; this.y = 0;
    this.yaw = 0; this.pitch = 0;
    this.floor = 0;
    this.route = null;
    this.target = null;
    this.controller = new AbortController();
    this.bind(joystick);
  }

  bind(joystick) {
    const options = { signal: this.controller.signal };
    window.addEventListener('keydown', event => {
      const key = event.key.toLowerCase();
      if (!this.active || !movementKeys.has(key) || event.target.closest?.('input, select, textarea, dialog')) return;
      event.preventDefault();
      this.keys.add(key);
      this.target = null;
    }, options);
    window.addEventListener('keyup', event => this.keys.delete(event.key.toLowerCase()), options);
    window.addEventListener('blur', () => this.keys.clear(), options);
    this.canvas.addEventListener('pointerdown', event => {
      if (!this.active || event.button !== 0) return;
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      this.canvas.setPointerCapture(event.pointerId);
    }, options);
    this.canvas.addEventListener('pointermove', event => {
      if (!this.active || this.drag?.id !== event.pointerId) return;
      this.yaw -= (event.clientX - this.drag.x) * 0.004;
      this.pitch = clamp(this.pitch - (event.clientY - this.drag.y) * 0.004, -1.38, 1.38);
      this.drag.x = event.clientX; this.drag.y = event.clientY;
      this.apply();
    }, options);
    const endLook = () => { this.drag = null; };
    this.canvas.addEventListener('pointerup', endLook, options);
    this.canvas.addEventListener('pointercancel', endLook, options);
    this.canvas.addEventListener('dblclick', event => {
      if (!this.active) return;
      const ray = this.viewer.rayFromPointer(event, this.camera);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.viewer.model.levels[this.floor].y);
      const hit = ray.intersectPlane(plane, new THREE.Vector3());
      if (hit && distance([this.x, this.z], [hit.x, hit.z]) < this.viewer.model.span * 2 && this.surface([hit.x, hit.z], this.floor)) {
        this.target = [hit.x, hit.z];
      }
    }, options);
    const joystickMove = event => {
      const rect = joystick.getBoundingClientRect(), radius = rect.width * 0.36;
      const dx = (event.clientX - rect.left - rect.width / 2) / radius;
      const dy = (event.clientY - rect.top - rect.height / 2) / radius;
      const length = Math.max(1, Math.hypot(dx, dy));
      this.joy = [dx / length, -dy / length];
      joystick.firstElementChild.style.transform = `translate(${this.joy[0] * radius}px, ${-this.joy[1] * radius}px)`;
      this.target = null;
    };
    let pointer = null;
    joystick.addEventListener('pointerdown', event => {
      if (!this.active || pointer != null) return;
      pointer = event.pointerId;
      joystick.setPointerCapture(event.pointerId);
      joystickMove(event);
    }, options);
    joystick.addEventListener('pointermove', event => { if (pointer === event.pointerId) joystickMove(event); }, options);
    const reset = () => {
      pointer = null;
      this.joy = [0, 0];
      joystick.firstElementChild.style.transform = '';
    };
    joystick.addEventListener('pointerup', reset, options);
    joystick.addEventListener('pointercancel', reset, options);
    this.resetJoystick = reset;
  }

  surface(point, floorIndex) {
    const { levels, bounds, span } = this.viewer.model;
    if (inside(point, levels[floorIndex].outline)) return true;
    if (floorIndex === 0) {
      const margin = span * 0.062;
      return point[0] >= bounds.left - margin && point[0] <= bounds.right + margin &&
        point[1] >= bounds.top - margin && point[1] <= bounds.bottom + margin;
    }
    return false;
  }

  blocked(point, floorIndex, furniture = true) {
    const level = this.viewer.model.levels[floorIndex];
    if (level.colliders.some(wall => segmentDistance(point, wall.a, wall.b) < wall.thickness / 2 + RADIUS)) return true;
    return furniture && this.viewer.furniture && level.furnitureColliders.some(box => {
      const x = clamp(point[0], box.left, box.right), z = clamp(point[1], box.top, box.bottom);
      return distance(point, [x, z]) < RADIUS;
    });
  }

  safeSpawn(floor, room) {
    const level = this.viewer.model.levels[floor], polygon = room?.polygon ?? level.outline;
    const anchor = room?.anchor ?? level.rooms[0]?.anchor ?? [this.viewer.model.cx, this.viewer.model.cz];
    const candidates = [anchor];
    for (let ring = 1; ring <= 12; ring++) for (let step = 0; step < 20; step++) {
      const angle = step / 20 * Math.PI * 2;
      candidates.push([anchor[0] + Math.cos(angle) * ring * 0.35, anchor[1] + Math.sin(angle) * ring * 0.35]);
    }
    return candidates.find(p => inside(p, polygon) && !this.blocked(p, floor) &&
      !this.viewer.model.stairRoutes.some(stair => stair.to === floor && inside(p, stair.hole)));
  }

  start(floor, room) {
    const position = this.safeSpawn(floor, room) ?? this.safeSpawn(floor);
    if (!position) return false;
    this.floor = floor; this.route = null;
    [this.x, this.z] = position;
    this.y = this.viewer.model.levels[floor].y;
    this.yaw = Math.PI * -0.10; this.pitch = -0.05;
    this.target = null;
    this.active = true;
    this.apply();
    return true;
  }

  stop() {
    this.active = false;
    this.keys.clear();
    this.drag = null;
    this.target = null;
    this.resetJoystick();
  }

  apply() {
    this.camera.position.set(this.x, this.y + EYE, this.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.viewer.dirty = true;
  }

  tryMove(point) {
    const old = [this.x, this.z];
    const { levels, stairRoutes } = this.viewer.model;
    let route = this.route;
    if (!route) route = stairRoutes.find(stair => {
      const endpoint = stair.from === this.floor ? stair.a : stair.to === this.floor ? stair.b : null;
      return endpoint && distance(point, endpoint) < Math.max(0.52, stair.width * 0.55) &&
        segmentDistance(point, stair.a, stair.b) < stair.width / 2 - RADIUS * 0.55;
    });
    let nextFloor = this.floor, y = levels[this.floor].y;
    if (!route && (!this.surface(point, this.floor) || this.blocked(point, this.floor) ||
      stairRoutes.some(stair => stair.to === this.floor && inside(point, stair.hole)))) return false;
    if (route) {
      const t = projection(point, route.a, route.b);
      const edgeDistance = segmentDistance(point, route.a, route.b);
      if (t <= 0.015 || t >= 0.985) {
        nextFloor = t <= 0.015 ? route.from : route.to;
        y = levels[nextFloor].y;
        if (!this.surface(point, nextFloor) || this.blocked(point, nextFloor)) return false;
        route = null;
      } else {
        if (edgeDistance > route.width / 2 - RADIUS * 0.45 || this.blocked(point, this.floor, false) && distance(point, old) >= 0.01) return false;
        y = interpolate([route.low, 0], [route.high, 0], t)[0];
      }
    }
    this.route = route;
    [this.x, this.z] = point;
    this.y = y;
    if (nextFloor !== this.floor) {
      this.floor = nextFloor;
      this.viewer.walkFloorChanged(nextFloor);
    }
    return true;
  }

  update(delta) {
    if (!this.active) return;
    const has = (...keys) => keys.some(key => this.keys.has(key)) ? 1 : 0;
    const side = has('d', 'arrowright') - has('a', 'arrowleft') + this.joy[0];
    const front = has('w', 'arrowup') - has('s', 'arrowdown') + this.joy[1];
    let dx = Math.cos(this.yaw) * side - Math.sin(this.yaw) * front;
    let dz = -Math.sin(this.yaw) * side - Math.cos(this.yaw) * front;
    const automatic = !!this.target;
    let length = Math.hypot(dx, dz);
    if (automatic) {
      dx = this.target[0] - this.x;
      dz = this.target[1] - this.z;
      length = Math.hypot(dx, dz);
      if (length < 0.18) { this.target = null; return; }
    }
    if (length < 0.02) return;
    const step = delta * (this.keys.has('shift') ? 4.4 : 2.15) / (automatic ? length : Math.max(1, length));
    if (this.tryMove([this.x + dx * step, this.z + dz * step])) this.apply();
    else if (automatic) this.target = null;
    else if ((Math.abs(dx) > 0.02 && this.tryMove([this.x + dx * step, this.z])) ||
      (Math.abs(dz) > 0.02 && this.tryMove([this.x, this.z + dz * step]))) this.apply();
  }

  dispose() { this.controller.abort(); }
}
