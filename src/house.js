import * as THREE from 'three';
import { boundsOf, clamp, distance, inside, interpolate, rectangle, solidParts, wallSegments } from './plan-geometry.js';

const SLAB = 0.19;

function tileTexture(kind) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const c = canvas.getContext('2d');
  const palettes = {
    wood: ['#ceb092', '#d9bc9e', '#c09b76', '#dfc2a4', '#d1ac86'],
    stone: ['#d1d5d0', '#e4e6df', '#d9ded7', '#cdd3d0'],
    clay: ['#b77f68', '#cb947b', '#bf826c', '#d7a38d'],
    grass: ['#687b53', '#768462', '#7a8d5d', '#6f8553'],
    concrete: ['#b0afa6', '#b9b8ad', '#c0beb1', '#b5b5ab'],
  };
  const colors = palettes[kind];
  let state = 56789;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const color = () => colors[Math.floor(random() * colors.length)];
  c.fillStyle = color(); c.fillRect(0, 0, 256, 256);
  if (kind === 'wood') {
    for (let z = 0; z < 256; z += 32) {
      const start = Math.floor(random() * 210) - 210;
      for (let x = start; x < 256; x += 210) {
        c.fillStyle = color(); c.fillRect(x, z, 209, 31);
      }
      for (let j = 0; j < 21; j++) {
        c.strokeStyle = random() > 0.4 ? '#4b302213' : '#ffefcd45';
        const x = random() * 256, y = z + random() * 30;
        c.beginPath(); c.moveTo(x, y); c.lineTo(Math.min(256, x + 10 + random() * 85), y + random() * 0.5); c.stroke();
      }
    }
  } else if (kind === 'stone' || kind === 'clay') {
    c.fillStyle = kind === 'stone' ? '#a9aeaa' : '#a87961'; c.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 128) {
      for (let x = 0; x < 256; x += 128) {
        c.fillStyle = color(); c.fillRect(x + 1, y + 1, 126, 126);
      }
    }
  }
  c.globalAlpha = kind === 'grass' ? 0.55 : 0.11;
  for (let i = 0; i < 3500; i++) {
    c.fillStyle = color(); c.fillRect(random() * 256, random() * 256, 1 + random() * 4, 1 + random() * 4);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

function makeMaterials() {
  const paint = (color, properties = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.83, ...properties });
  return {
    outer: paint(0xdedacd), inner: paint(0xf4efe3), cut: paint(0x9b9b8b),
    edge: paint(0xc5c3b5), roof: paint(0xb3b9ae), parapet: paint(0xd9ddd0),
    frame: paint(0x2e3435, { metalness: 0.27 }),
    glass: paint(0x9dc9d4, { opacity: 0.46, transparent: true, depthWrite: false, roughness: 0.12 }),
    woodwork: paint(0x9d704e), paleWood: paint(0xc49b73), white: paint(0xefede4),
    fabric: paint(0x828e79), linen: paint(0xe6dcd0), accent: paint(0xbc7c63),
    charcoal: paint(0x4e595a), basin: paint(0xf2f2e9, { roughness: 0.25 }),
    metal: paint(0x929a99, { metalness: 0.58, roughness: 0.32 }),
    leaf: paint(0x566d45), leafLight: paint(0x82905c), soil: paint(0x86736b),
    wood: paint(0xffffff, { map: tileTexture('wood') }),
    stone: paint(0xffffff, { map: tileTexture('stone') }),
    clay: paint(0xffffff, { map: tileTexture('clay') }),
    grass: paint(0xffffff, { map: tileTexture('grass') }),
    concrete: paint(0xffffff, { map: tileTexture('concrete') }),
  };
}

function textureFor(room, materials) {
  const finish = room.finish.toLowerCase();
  if (/grass|lawn/.test(finish)) return materials.grass;
  if (/terracotta|paver/.test(finish)) return materials.clay;
  if (/stone|tile|marble|porcelain/.test(finish)) return materials.stone;
  if (/concrete|cement/.test(finish)) return materials.concrete;
  return materials.wood;
}

function attachMesh(parent, geometry, material, x, y, z, shadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function box(parent, material, x, y, z, width, height, depth) {
  return attachMesh(parent, new THREE.BoxGeometry(width, height, depth), material, x, y, z, !material.transparent);
}

function polygonPath(path, polygon) {
  path.moveTo(polygon[0][0], -polygon[0][1]);
  for (const [x, z] of polygon.slice(1)) path.lineTo(x, -z);
  path.closePath();
  return path;
}

function slab(parent, material, polygon, height, thickness = 0, holes = [], edgeMaterial = material) {
  if (polygon.length < 3) return null;
  const shape = polygonPath(new THREE.Shape(), polygon);
  for (const hole of holes) {
    if (hole.every(p => inside(p, polygon))) shape.holes.push(polygonPath(new THREE.Path(), hole));
  }
  const geometry = thickness
    ? new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, steps: 1 })
    : new THREE.ShapeGeometry(shape);
  const uv = geometry.attributes.uv, positions = geometry.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, positions.getX(i) * 0.83, positions.getY(i) * 0.83);
  const mesh = attachMesh(parent, geometry, thickness ? [material, edgeMaterial] : material, 0, height, 0, Boolean(thickness));
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

function wallGroup(parent, a, b, y) {
  const group = new THREE.Group();
  group.position.set(a[0], y, a[1]);
  group.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
  parent.add(group);
  return group;
}

function wallIsExterior(wall, level) {
  if (wall.exterior != null) return wall.exterior;
  const middle = interpolate(wall.a, wall.b, 0.5), length = distance(wall.a, wall.b);
  const offset = wall.thickness * 0.75 + 0.08;
  const dx = (wall.b[1] - wall.a[1]) * offset / length, dz = (wall.a[0] - wall.b[0]) * offset / length;
  return !inside([middle[0] + dx, middle[1] + dz], level.outline) || !inside([middle[0] - dx, middle[1] - dz], level.outline);
}

function buildWall(parent, wall, level, materials, cuttable) {
  const length = distance(wall.a, wall.b), thickness = wall.thickness;
  const group = wallGroup(parent, wall.a, wall.b, level.y);
  const finish = wallIsExterior(wall, level) ? materials.outer : materials.inner;
  const sides = [finish, finish, materials.cut, finish, finish, finish];
  const panel = (left, right, bottom, top) => {
    if (right - left < 0.003 || top - bottom < 0.003) return;
    const mesh = box(group, sides, (left + right) / 2, (top + bottom) / 2, 0, right - left, top - bottom, thickness);
    cuttable.push({ mesh, bottom, top, y: level.y });
  };
  for (const [left, right] of solidParts(wall)) panel(left * length, right * length, 0, level.height);
  for (const opening of wall.openings) {
    const left = length * opening.from, right = length * opening.to, width = right - left, center = (left + right) / 2;
    if (opening.type === 'door') {
      const head = Math.min(level.height - 0.13, 2.14);
      panel(left, right, head, level.height);
      if (width < 0.09) continue;
      for (const x of [left + 0.022, right - 0.022]) box(group, materials.woodwork, x, head / 2, 0, 0.045, head, thickness + 0.035);
      box(group, materials.woodwork, center, head - 0.025, 0, width, 0.05, thickness + 0.035);
      if (width >= 0.55 && width <= 1.4) {
        const hinge = new THREE.Group();
        hinge.position.x = left + 0.045;
        hinge.rotation.y = -Math.PI * 0.46;
        group.add(hinge);
        box(hinge, materials.woodwork, (width - 0.075) / 2, (head - 0.08) / 2 + 0.028, 0, width - 0.075, head - 0.08, 0.042);
        box(hinge, materials.metal, width - 0.15, 1, 0.045, 0.085, 0.024, 0.035);
      }
    } else {
      const bottom = Math.min(level.height * 0.42, 0.86), top = Math.min(level.height - 0.18, 2.25);
      panel(left, right, 0, bottom); panel(left, right, top, level.height);
      if (width < 0.09) continue;
      for (const y of [bottom + 0.025, top - 0.025]) box(group, materials.frame, center, y, 0, width, 0.048, 0.075);
      for (const x of [left + 0.024, right - 0.024]) box(group, materials.frame, x, (bottom + top) / 2, 0, 0.048, top - bottom, 0.075);
      box(group, materials.glass, center, (bottom + top) / 2, 0, width - 0.065, top - bottom - 0.06, 0.028);
      const mullions = Math.floor(width / 1.15);
      for (let i = 1; i <= mullions; i++) box(group, materials.frame, left + width * i / (mullions + 1), (bottom + top) / 2, 0, 0.035, top - bottom, 0.078);
      box(group, materials.edge, center, bottom - 0.025, 0, width + 0.07, 0.05, thickness + 0.06);
    }
  }
}

function plant(parent, materials, x, z, size) {
  const pot = new THREE.CylinderGeometry(size * 0.23, size * 0.17, size * 0.37, 10);
  attachMesh(parent, pot, materials.soil, x, size * 0.185, z);
  attachMesh(parent, new THREE.CylinderGeometry(size * 0.035, size * 0.045, size * 0.60, 7), materials.woodwork, x, size * 0.55, z);
  for (let n = 0; n < 5; n++) {
    const angle = n * Math.PI * 2 / 5;
    const leaf = attachMesh(parent, new THREE.IcosahedronGeometry(size * 0.27, 1), n % 2 ? materials.leaf : materials.leafLight,
      x + Math.cos(angle) * size * 0.18, size * (0.75 + n % 3 * 0.06), z + Math.sin(angle) * size * 0.18);
    leaf.scale.y = 1.35;
  }
}

function furnish(parent, room, level, materials) {
  if (['room', 'hall', 'garage'].includes(room.type)) return;
  const bounds = boundsOf(room.polygon);
  const width = bounds.right - bounds.left, depth = bounds.bottom - bounds.top;
  const group = new THREE.Group();
  const [x, z] = room.anchor;
  group.position.set(x, level.y + 0.01, z);
  const scale = Math.max(0.47, Math.min(1, width / 3.4, depth / 3.7));
  group.scale.set(scale, 1, scale);
  const block = (material, dx, y, dz, w, h, d) => box(group, materials[material], dx, y, dz, w, h, d);
  const obstacle = (dx, dz, w, d) => {
    const area = { left: x + (dx - w / 2) * scale, right: x + (dx + w / 2) * scale,
      top: z + (dz - d / 2) * scale, bottom: z + (dz + d / 2) * scale };
    level.furnitureColliders.push({ kind: 'box', ...area });
  };
  const table = (dx, dz, w, d, height = 0.76) => {
    block('paleWood', dx, height, dz, w, 0.07, d);
    for (const ox of [-1, 1]) for (const oz of [-1, 1]) {
      block('woodwork', dx + ox * (w / 2 - 0.06), height / 2, dz + oz * (d / 2 - 0.06), 0.05, height, 0.05);
    }
    obstacle(dx, dz, w, d);
  };
  const chair = (dx, dz, toward = 1) => {
    block('fabric', dx, 0.45, dz, 0.46, 0.12, 0.43);
    block('paleWood', dx, 0.25, dz, 0.37, 0.42, 0.35);
    block('fabric', dx, 0.65, dz - 0.18 * toward, 0.44, 0.43, 0.075);
    obstacle(dx, dz, 0.43, 0.43);
  };
  if (room.type === 'bedroom') {
    const dz = -0.43;
    block('paleWood', 0, 0.19, dz, 1.62, 0.34, 2.03);
    block('linen', 0, 0.39, dz, 1.56, 0.18, 1.99);
    block('accent', 0, 0.51, dz + 0.28, 1.56, 0.08, 1.42);
    block('woodwork', 0, 0.62, dz - 1, 1.71, 0.96, 0.09);
    for (const side of [-1, 1]) {
      block('white', side * 0.39, 0.53, dz - 0.65, 0.58, 0.13, 0.36);
      block('woodwork', side * 1.09, 0.28, dz - 0.72, 0.39, 0.56, 0.46);
      obstacle(side * 1.09, dz - 0.72, 0.39, 0.46);
    }
    obstacle(0, dz, 1.64, 2.03);
  } else if (room.type === 'living') {
    const dz = -0.85;
    block('linen', 0, 0.015, 0, 2.55, 0.025, 2.6);
    block('fabric', 0, 0.30, dz, 2.38, 0.50, 0.92);
    block('fabric', 0, 0.72, dz - 0.35, 2.38, 0.60, 0.22);
    for (const side of [-1, 1]) {
      block('fabric', side * 1.12, 0.60, dz, 0.18, 0.39, 0.89);
      block('accent', side * 0.73, 0.69, dz - 0.20, 0.33, 0.29, 0.21);
    }
    obstacle(0, dz, 2.38, 0.92);
    table(0, 0.39, 1.20, 0.54, 0.42);
    plant(group, materials, -1.2, 1.08, 0.68);
  } else if (room.type === 'dining' || room.type === 'terrace') {
    table(0, -0.48, 1.65, 0.86);
    for (const dx of [-0.48, 0.48]) { chair(dx, -1.17); chair(dx, 0.21, -1); }
    plant(group, materials, 1.05, -1.20, 0.53);
  } else if (room.type === 'kitchen' || room.type === 'utility') {
    block('woodwork', -0.36, 0.43, -1.24, 2.14, 0.84, 0.59);
    block('white', -0.36, 0.88, -1.24, 2.21, 0.065, 0.66);
    for (let i = 0; i < 4; i++) {
      block('paleWood', -1.18 + i * 0.53, 0.46, -0.93, 0.50, 0.74, 0.035);
      block('metal', -1.18 + i * 0.53, 0.70, -0.90, 0.13, 0.025, 0.014);
    }
    block('metal', -0.85, 0.92, -1.24, 0.50, 0.024, 0.41);
    block('charcoal', 0.15, 0.92, -1.24, 0.53, 0.025, 0.43);
    block('charcoal', 1.14, 0.94, -1.24, 0.65, 1.87, 0.64);
    obstacle(-0.36, -1.24, 2.21, 0.66); obstacle(1.14, -1.24, 0.65, 0.64);
  } else if (room.type === 'bathroom') {
    block('paleWood', -0.63, 0.45, -1.06, 0.74, 0.87, 0.49);
    block('basin', -0.63, 0.91, -1.06, 0.74, 0.08, 0.51);
    block('metal', -0.63, 1.02, -1.22, 0.04, 0.2, 0.05);
    block('basin', 0.34, 0.3, -1.07, 0.42, 0.47, 0.62);
    block('basin', 0.34, 0.62, -1.31, 0.44, 0.36, 0.16);
    block('stone', 0.87, 0.025, 0.28, 0.80, 0.07, 0.89);
    block('glass', 1.29, 0.94, 0.28, 0.035, 1.85, 0.93);
    obstacle(-0.63, -1.06, 0.74, 0.49); obstacle(0.34, -1.07, 0.44, 0.69);
  } else if (room.type === 'study') {
    table(0, -0.89, 1.64, 0.60);
    block('charcoal', 0, 1.02, -1.02, 0.51, 0.34, 0.065);
    chair(0, -0.21, -1);
  } else if (room.type === 'closet') {
    block('paleWood', 0, 0.98, -1.0, 1.80, 1.95, 0.55);
    block('woodwork', 0, 0.99, -0.715, 0.025, 1.9, 0.03);
    obstacle(0, -1, 1.8, 0.56);
  } else if (room.type === 'garden') {
    for (const offset of [-1.12, 0, 1.12]) plant(group, materials, offset, -1.1, 0.9);
    block('paleWood', 0, 0.42, 0.54, 1.46, 0.14, 0.43);
    obstacle(0, 0.54, 1.46, 0.43);
  }
  const local = new THREE.Box3().setFromObject(group);
  const fits = rectangle({ left: local.min.x, right: local.max.x, top: local.min.z, bottom: local.max.z }).every(point => inside(point, room.polygon));
  if (fits) parent.add(group);
  else group.traverse(object => object.geometry?.dispose());
}

function stairFootprint(stair) {
  const length = distance(stair.a, stair.b), half = stair.width / 2 + 0.05;
  const dx = (stair.b[1] - stair.a[1]) / length * half, dz = (stair.a[0] - stair.b[0]) / length * half;
  const bump = ([x, z], sign) => [x + sign * dx, z + sign * dz];
  return [bump(stair.a, 1), bump(stair.b, 1), bump(stair.b, -1), bump(stair.a, -1)];
}

function buildStair(parent, stair, level, materials) {
  const length = distance(stair.a, stair.b);
  const stairGroup = wallGroup(parent, stair.a, stair.b, level.y);
  const steps = Math.ceil(level.height / 0.19);
  const run = length / steps;
  const rise = (level.height + SLAB) / steps;
  for (let i = 0; i < steps; i++) {
    // The upper slab is the last tread.
    const height = rise * (i + 1);
    box(stairGroup, materials.paleWood, run * (i + 0.5), height - 0.06, 0, run + 0.01, 0.12, stair.width);
    if (i % Math.max(1, Math.ceil(0.55 / run)) === 0) {
      box(stairGroup, materials.frame, run * (i + 0.5), height + 0.40, stair.width * 0.49, 0.037, 0.83, 0.038);
    }
  }
  const rail = box(stairGroup, materials.woodwork, length / 2, (level.height + SLAB) / 2 + 0.84, stair.width * 0.49,
    Math.hypot(length, level.height + SLAB), 0.045, 0.054);
  rail.rotation.z = Math.atan2(level.height + SLAB, length);
}

function buildRoof(level, previous, materials) {
  const { group, outline, y } = level;
  const holes = previous.stairs.map(stairFootprint);
  slab(group, materials.clay, outline, y - SLAB, SLAB, holes, materials.edge);
  for (const [index, a] of outline.entries()) {
    const b = outline[(index + 1) % outline.length], length = distance(a, b);
    if (length < 0.02) continue;
    const edge = wallGroup(group, a, b, y);
    box(edge, materials.parapet, length / 2, 0.51, 0, length + 0.09, 1.02, 0.13);
    box(edge, materials.edge, length / 2, 1.035, 0, length + 0.11, 0.047, 0.20);
    level.colliders.push({ a, b, thickness: 0.13 });
  }
}

export function buildScene(house) {
  const root = new THREE.Group(), materials = makeMaterials(), levels = [], cuttable = [], stairRoutes = [];
  let y = 0;
  for (const floor of house.floors) {
    const group = new THREE.Group(), furnishing = new THREE.Group();
    group.add(furnishing); root.add(group);
    levels.push({ ...floor, y, group, furnishing, colliders: floor.walls.flatMap(wall => wallSegments(wall, true)), furnitureColliders: [] });
    y += floor.height + SLAB;
  }
  const top = levels.at(-1);
  if (house.roof) {
    const group = new THREE.Group(), furnishing = new THREE.Group();
    const roofBounds = boundsOf(top.outline);
    let anchor = [(roofBounds.left + roofBounds.right) / 2, (roofBounds.top + roofBounds.bottom) / 2];
    if (!inside(anchor, top.outline)) anchor = top.rooms.find(room => inside(room.anchor, top.outline))?.anchor ?? interpolate(top.outline[0], anchor, 0.18);
    const room = { name: 'Roof terrace', polygon: top.outline, anchor, type: 'terrace', finish: 'Terracotta pavers' };
    group.add(furnishing); root.add(group);
    levels.push({ y, name: 'Roof', outline: top.outline, rooms: [room], height: 1.1,
      roof: true, group, furnishing, stairs: [], walls: [], colliders: [], furnitureColliders: [] });
  }
  for (const [index, level] of levels.entries()) {
    const previous = levels[index - 1];
    const next = levels[index + 1];
    if (level.roof) buildRoof(level, previous, materials);
    else {
      const holes = previous?.stairs.map(stairFootprint) || [];
      slab(level.group, materials.concrete, level.outline, level.y - SLAB, SLAB, holes, materials.edge);
      for (const room of level.rooms) {
        slab(level.group, textureFor(room, materials), room.polygon, level.y + 0.008, 0, holes);
      }
      for (const wall of level.walls) buildWall(level.group, wall, level, materials, cuttable);
      if (next) for (const stair of level.stairs) {
        buildStair(level.group, stair, level, materials);
        stairRoutes.push({ ...stair, from: index, to: index + 1, low: level.y, high: next.y, hole: stairFootprint(stair) });
      }
    }
    for (const room of level.rooms) {
      const before = level.furnitureColliders.length;
      const children = level.furnishing.children.length;
      furnish(level.furnishing, room, level, materials);
      if (level.furnishing.children.length === children) level.furnitureColliders.length = before;
    }
  }
  if (!house.roof) {
    const cover = new THREE.Group();
    root.add(cover);
    slab(cover, materials.roof, top.outline, y - SLAB, SLAB, [], materials.edge);
  }
  const outline = levels.flatMap(level => level.outline);
  const bounds = boundsOf(outline);
  const span = Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top, 4);
  const cx = (bounds.left + bounds.right) / 2, cz = (bounds.top + bounds.bottom) / 2;
  const terrain = new THREE.MeshStandardMaterial({ color: 0xb7bbae, roughness: 0.97 });
  box(root, materials.edge, cx, -0.27, cz, bounds.right - bounds.left + span * 0.16, 0.19, bounds.bottom - bounds.top + span * 0.16);
  const ground = attachMesh(root, new THREE.PlaneGeometry(span * 150, span * 150), terrain, cx, -0.377, cz, false);
  ground.rotation.x = -Math.PI / 2;
  return { root, levels, stairRoutes, cuttable, bounds, span, cx, cz, height: y + (house.roof ? 1.1 : 0),
    materials: [...Object.values(materials), terrain] };
}

export function cutWalls(parts, height) {
  for (const { mesh, bottom, top, y } of parts) {
    const h = clamp(height - y, bottom, top);
    mesh.visible = h > bottom + 0.005;
    mesh.scale.y = (h - bottom) / (top - bottom);
    mesh.position.y = (bottom + h) / 2;
  }
}
