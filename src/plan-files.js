import { boundsOf, distance, inside, makeRoom, rectangle, roomKind, ROOM_TYPES } from './plan-geometry.js';
import PlanWorker from './plan-worker.js?worker&inline';

const LONG_EDGE = 960;
const createCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const pointIsValid = p => Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100000);
const polygonIsValid = p => Array.isArray(p) && p.length >= 3 && p.every(pointIsValid);

export function floorName(index) {
  return ['Ground floor', 'First floor', 'Second floor', 'Third floor'][index] || `Floor ${index + 1}`;
}

function title(name) {
  return name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'My house';
}

let worker, workerId = 0;
const pending = new Map();

function detect(image, labels) {
  if (!worker) {
    worker = new PlanWorker();
    worker.onmessage = ({ data: { id, result, error } }) => {
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(result);
    };
    worker.onerror = () => {
      for (const job of pending.values()) job.reject(new Error('The plan detector could not start.'));
      pending.clear();
      worker.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++workerId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, image, labels }, [image.data.buffer]);
  });
}

async function reviewLayer(canvas, name, labels = []) {
  const geometry = await detect(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height), labels);
  return { ...geometry, name, source: canvas, imageWidth: canvas.width, imageHeight: canvas.height,
    height: 2.8, offsetX: 0, offsetZ: 0, stairs: [] };
}

function svgLabels(text, width, height) {
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  const viewBox = svg.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number);
  const [left, top, w, h] = viewBox?.length === 4 ? viewBox : [0, 0, width, height];
  if (!(w > 0 && h > 0)) return [];
  return [...svg.querySelectorAll('text')].filter(node => !node.closest('[transform]')).flatMap(node => {
    const x = Number.parseFloat(node.getAttribute('x')), y = Number.parseFloat(node.getAttribute('y'));
    return Number.isFinite(x + y) ? [{ text: node.textContent.trim(), point: [(x - left) * width / w, (y - top) * height / h] }] : [];
  });
}

async function readImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const factor = LONG_EDGE / Math.max(image.naturalWidth, image.naturalHeight);
    const canvas = createCanvas(Math.max(1, Math.round(image.naturalWidth * factor)), Math.max(1, Math.round(image.naturalHeight * factor)));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const labels = /\.svg$/i.test(file.name) ? svgLabels(await file.text(), canvas.width, canvas.height) : [];
    return await reviewLayer(canvas, '', labels);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readPdf(file, onProgress) {
  const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  GlobalWorkerOptions.workerSrc = workerUrl;
  const documentTask = getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, useSystemFonts: true,
    useWasm: false, stopAtErrors: false });
  try {
    const pdf = await documentTask.promise;
    const layers = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      onProgress(`Reading PDF page ${i} of ${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: LONG_EDGE / Math.max(original.width, original.height) });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas, viewport }).promise;
      const { items } = await page.getTextContent();
      const labels = items.filter(item => item.str?.trim() && item.transform).map(item => ({
        text: item.str.trim(), point: viewport.convertToViewportPoint(item.transform[4] + item.width / 2, item.transform[5]),
      }));
      layers.push(await reviewLayer(canvas, '', labels));
      page.cleanup();
    }
    return layers;
  } finally {
    await documentTask.destroy();
  }
}

function readRoom(room) {
  if (!polygonIsValid(room?.polygon)) throw new Error('Each room needs a polygon of at least three [x, z] points.');
  const type = Object.hasOwn(ROOM_TYPES, room.type) ? room.type : 'room';
  const bounds = boundsOf(room.polygon);
  let anchor = pointIsValid(room.anchor) ? room.anchor : [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2];
  if (!inside(anchor, room.polygon)) {
    for (let z = 1; z < 10 && !inside(anchor, room.polygon); z++) {
      for (let x = 1; x < 10; x++) {
        const sample = [bounds.left + (bounds.right - bounds.left) * x / 10, bounds.top + (bounds.bottom - bounds.top) * z / 10];
        if (inside(sample, room.polygon)) { anchor = sample; break; }
      }
    }
  }
  return { ...makeRoom(String(room.name || ROOM_TYPES[type][0]).slice(0, 80), room.polygon, anchor, type),
    ...(typeof room.finish === 'string' ? { finish: room.finish.slice(0, 80) } : {}) };
}

function readWall(wall) {
  if (!pointIsValid(wall?.a) || !pointIsValid(wall.b) || distance(wall.a, wall.b) < 0.02) {
    throw new Error('Each wall needs distinct endpoints a and b.');
  }
  let end = 0;
  const openings = (Array.isArray(wall.openings) ? wall.openings : []).map(opening => {
    const { from, to, type } = opening || {};
    if (!['door', 'window'].includes(type) || !Number.isFinite(from) || !Number.isFinite(to) || !(from >= 0 && to > from && to <= 1)) {
      throw new Error('An opening needs a door or window type and a valid interval from 0 to 1.');
    }
    return { from, to, type };
  }).sort((a, b) => a.from - b.from);
  for (const opening of openings) {
    if (opening.from < end) throw new Error('Openings on the same wall cannot overlap.');
    end = opening.to;
  }
  return { a: wall.a, b: wall.b, thickness: positive(wall.thickness, 0.18), openings,
    ...(typeof wall.exterior === 'boolean' ? { exterior: wall.exterior } : {}) };
}

function positive(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function readStair(stair) {
  if (!pointIsValid(stair?.a) || !pointIsValid(stair.b) || distance(stair.a, stair.b) < 0.5) {
    throw new Error('Each stair needs distinct bottom and top endpoints.');
  }
  return { a: stair.a, b: stair.b, width: positive(stair.width, 1) };
}

export function parseHouse(data) {
  if (!Array.isArray(data?.floors) || !data.floors.length) throw new Error('A House Viewer project needs at least one floor.');
  return {
    name: String(data.name || 'My house').slice(0, 80),
    estimated: Boolean(data.estimated),
    roof: data.roof !== false,
    floors: data.floors.map((floor, index) => {
      if (!floor || !Array.isArray(floor.walls)) throw new Error('Each floor needs a walls array.');
      const walls = floor.walls.map(readWall), rooms = (floor.rooms ?? []).map(readRoom);
      const points = [...walls.flatMap(({ a, b }) => [a, b]), ...rooms.flatMap(room => room.polygon)];
      const outline = polygonIsValid(floor.outline) ? floor.outline : points.length ? rectangle(boundsOf(points)) : [];
      if (outline.length < 3) throw new Error('Each floor needs an outline, rooms, or walls.');
      return { name: String(floor.name || floorName(index)).slice(0, 80), height: positive(floor.height, 2.8), walls,
        rooms, outline, stairs: (floor.stairs ?? []).map(readStair) };
    }),
  };
}

function houseDraft(house) {
  const allPoints = house.floors.flatMap(floor => floor.outline);
  const bounds = boundsOf(allPoints), scale = 780 / Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top, 1);
  const toPixel = p => [(p[0] - bounds.left) * scale + 40, (p[1] - bounds.top) * scale + 40];
  return {
    name: house.name, roof: house.roof, estimated: house.estimated, origin: toPixel([0, 0]),
    floors: house.floors.map(floor => ({
      ...floor, source: null, detection: 'structured', ratio: 1 / scale,
      imageWidth: Math.ceil((bounds.right - bounds.left) * scale + 80),
      imageHeight: Math.ceil((bounds.bottom - bounds.top) * scale + 80),
      offsetX: 0, offsetZ: 0,
      width: (boundsOf(floor.outline).right - boundsOf(floor.outline).left),
      originalWidth: (boundsOf(floor.outline).right - boundsOf(floor.outline).left),
      footprint: floor.outline.map(toPixel),
      walls: floor.walls.map(wall => ({ ...wall, a: toPixel(wall.a), b: toPixel(wall.b), thickness: wall.thickness * scale })),
      rooms: floor.rooms.map(room => ({ ...room, polygon: room.polygon.map(toPixel), anchor: toPixel(room.anchor) })),
      stairs: floor.stairs.map(stair => ({ ...stair, a: toPixel(stair.a), b: toPixel(stair.b), width: stair.width * scale })),
    })),
  };
}

export async function readPlans(files, onProgress) {
  const json = files.filter(file => /\.json$/i.test(file.name));
  if (json.length) {
    if (files.length !== 1) throw new Error('Open one project JSON on its own.');
    return houseDraft(parseHouse(JSON.parse(await json[0].text())));
  }
  const floors = [];
  for (const file of files) {
    onProgress(`Reading ${file.name}…`);
    if (/\.pdf$/i.test(file.name)) floors.push(...await readPdf(file, onProgress));
    else if (/\.(png|jpe?g|webp|svg|bmp|gif|avif)$/i.test(file.name)) floors.push(await readImage(file));
    else throw new Error(`Unsupported file: ${file.name}. Choose an image, PDF, or House Viewer JSON.`);
  }
  for (const [index, floor] of floors.entries()) {
    floor.name = floorName(index);
    floor.width = null;
  }
  const unlabeled = floors.filter(floor => floor.rooms.some(room => room.type === 'room'));
  if (unlabeled.length) {
    onProgress('Reading room labels…');
    let reader, timer, cancelled = false;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Room label detection timed out.')), 18000);
    });
    const scan = async () => {
      reader = await (await import('./ocr.js')).makeReader();
      try {
        for (const floor of unlabeled) {
          if (cancelled) return;
          const labels = await reader.read(floor.source);
          if (cancelled) return;
          for (const room of floor.rooms) {
            if (room.type !== 'room') continue;
            const label = labels.find(item => item.text.length <= 64 && roomKind(item.text) !== 'room' && inside(item.point, room.polygon));
            if (!label) continue;
            const type = roomKind(label.text);
            Object.assign(room, { type, name: label.text, finish: ROOM_TYPES[type][1] });
          }
        }
      } finally {
        void reader.close();
      }
    };
    try {
      await Promise.race([scan(), timeout]);
    } catch {
      // The detected geometry is still editable when OCR is unavailable.
      cancelled = true;
      if (reader) void reader.close();
    } finally {
      clearTimeout(timer);
    }
  }
  return { name: title(files[0].name), floors, roof: true, estimated: false };
}

export function draftBounds(floor) {
  const points = [...floor.footprint, ...floor.rooms.flatMap(room => room.polygon), ...floor.walls.flatMap(({ a, b }) => [a, b])];
  return points.length ? boundsOf(points) : { left: 0, top: 0, right: floor.imageWidth, bottom: floor.imageHeight };
}

export function buildHouse(draft) {
  const floorBounds = draft.floors.map(draftBounds);
  const worldWidth = draft.floors[0].width || 12;
  return parseHouse({
    name: draft.name,
    estimated: draft.estimated || draft.floors.some(floor => !floor.width),
    roof: draft.roof,
    floors: draft.floors.map((floor, index) => {
      const bounds = floorBounds[index];
      const span = Math.max(1, bounds.right - bounds.left);
      const savedScale = floor.ratio && floor.width === floor.originalWidth ? floor.ratio : null;
      const scale = savedScale ?? (floor.width ? floor.width / span : worldWidth / span);
      const center = [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2];
      const origin = floor.ratio ? draft.origin : center;
      const referenceScale = floor.ratio ?? scale;
      const toWorld = ([x, z]) => [
        (x - center[0]) * scale + (center[0] - origin[0]) * referenceScale + floor.offsetX,
        (z - center[1]) * scale + (center[1] - origin[1]) * referenceScale + floor.offsetZ,
      ];
      return {
        name: floor.name, height: floor.height,
        outline: (floor.footprint.length >= 3 ? floor.footprint : rectangle(bounds)).map(toWorld),
        walls: floor.walls.map(wall => ({
          ...wall, a: toWorld(wall.a), b: toWorld(wall.b), thickness: Math.min(0.65, Math.max(0.08, wall.thickness * scale)),
        })),
        rooms: floor.rooms.map(room => ({ ...room, anchor: toWorld(room.anchor), polygon: room.polygon.map(toWorld) })),
        stairs: floor.stairs.map(stair => ({ ...stair, a: toWorld(stair.a), b: toWorld(stair.b), width: Math.max(0.65, stair.width * scale) })),
      };
    }),
  });
}
