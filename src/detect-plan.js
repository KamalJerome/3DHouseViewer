import { boundsOf, distance, inside, makeRoom, rectangle, roomKind, segmentDistance } from './plan-geometry.js';

function inkMask({ data, width, height }) {
  const luminance = new Uint8Array(width * height);
  let bright = 0;
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4, alpha = data[p + 3] / 255;
    luminance[i] = (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) * alpha + 255 * (1 - alpha);
    if (luminance[i] > 140) bright++;
  }
  const inverted = bright < luminance.length * 0.48;
  return luminance.map(level => Number(inverted ? level > 155 : level < 165));
}

function runsInDirection(mask, width, height, vertical, span) {
  const axis = vertical ? height : width, cross = vertical ? width : height;
  const strips = [];
  let previous = [];
  for (let row = 0; row < cross; row++) {
    const current = [];
    let start = -1, last = -1;
    for (let col = 0; col <= axis + 1; col++) {
      const ink = col < axis && mask[vertical ? col * width + row : row * width + col];
      if (ink) {
        if (start < 0) start = col;
        last = col;
      } else if (start >= 0 && col - last > 1) {
        if (last - start >= span * 0.033) {
          const length = last - start;
          const strip = previous.find(item => !current.includes(item) &&
            Math.min(item.end, last) - Math.max(item.start, start) >= Math.max(length, item.end - item.start) * 0.69);
          if (strip) {
            strip.start = Math.min(strip.start, start);
            strip.end = Math.max(strip.end, last);
            strip.lastRow = row;
            current.push(strip);
          } else {
            const created = { start, end: last, firstRow: row, lastRow: row };
            strips.push(created);
            current.push(created);
          }
        }
        start = -1;
      }
    }
    previous = current;
  }
  return strips
    .filter(s => s.lastRow - s.firstRow < span * 0.09 &&
      (s.end - s.start > span * 0.095 || s.lastRow > s.firstRow && s.end - s.start > span * 0.052))
    .map(s => ({ ...s, center: (s.firstRow + s.lastRow) / 2, thickness: s.lastRow - s.firstRow + 1, openings: [] }));
}

function consolidate(strips, mask, width, height, vertical, span) {
  const merged = [];
  for (const line of strips.sort((a, b) => b.end - b.start - (a.end - a.start))) {
    const duplicate = merged.find(other => {
      const overlap = Math.min(line.end, other.end) - Math.max(line.start, other.start);
      return overlap > 0.73 * (line.end - line.start) &&
        Math.abs(line.center - other.center) < Math.max(3, span * 0.026) &&
        (line.thickness < 4 || other.thickness < 4 || Math.abs(line.center - other.center) < (line.thickness + other.thickness) / 2 + 2);
    });
    if (!duplicate) {
      merged.push(line);
      continue;
    }
    if (line.start < duplicate.start - 3 || line.end > duplicate.end + 3) continue;
    // Outline-only plans often mark the two faces of a wall with thin parallel strokes.
    const offset = Math.abs(line.center - duplicate.center);
    if (line.thickness < 4 && duplicate.thickness < span * 0.028 && offset > 2) {
      duplicate.thickness = Math.max(duplicate.thickness, offset + line.thickness);
      duplicate.center = (line.center + duplicate.center) / 2;
    }
  }
  const clean = [];
  for (const line of merged.sort((a, b) => a.start - b.start)) {
    const prev = clean.find(other => Math.abs(other.center - line.center) <= Math.max(2, Math.min(5, Math.min(line.thickness, other.thickness) * 0.5)) &&
      line.start - other.end < span * 0.105 && line.end > other.end);
    if (!prev) {
      clean.push(line);
      continue;
    }
    const gap = line.start - prev.end;
    if (gap > span * 0.018) {
      let thinInk = 0;
      const row = Math.round((line.center + prev.center) / 2);
      for (let col = Math.ceil(prev.end + 2); col < line.start - 1; col++) {
        let found = false;
        for (let delta = -2; delta <= 2; delta++) {
          const r = row + delta;
          if (r >= 0 && r < (vertical ? width : height)) found ||= Boolean(mask[vertical ? col * width + r : r * width + col]);
        }
        if (found) thinInk++;
      }
      prev.openings.push({ type: thinInk > gap * 0.65 ? 'window' : 'door', start: prev.end, end: line.start });
    }
    prev.end = line.end;
    prev.openings.push(...line.openings);
    prev.thickness = Math.max(prev.thickness, line.thickness);
  }
  return clean.map(line => {
    const point = along => vertical ? [line.center, along] : [along, line.center];
    const length = line.end - line.start;
    return { a: point(line.start), b: point(line.end), thickness: Math.max(2.5, line.thickness),
      openings: line.openings.map(({ type, start, end }) => ({ type, from: (start - line.start) / length, to: (end - line.start) / length })) };
  });
}

function connectedWalls(walls, tolerance) {
  const parts = [];
  const unseen = new Set(walls);
  while (unseen.size) {
    const first = unseen.values().next().value;
    const group = [first];
    unseen.delete(first);
    for (const last of group) {
      for (const wall of unseen) {
        const offset = Math.max(tolerance, (wall.thickness + last.thickness) / 2 + 1);
        if (Math.min(segmentDistance(wall.a, last.a, last.b), segmentDistance(wall.b, last.a, last.b),
          segmentDistance(last.a, wall.a, wall.b), segmentDistance(last.b, wall.a, wall.b)) <= offset) {
          group.push(wall);
          unseen.delete(wall);
        }
      }
    }
    parts.push({ group, score: group.reduce((sum, wall) => sum + distance(wall.a, wall.b), 0) });
  }
  parts.sort((a, b) => b.score - a.score);
  const primary = parts[0];
  if (!primary) return [];
  return parts.flatMap(({ group, score }) => score === primary.score || group.length >= 3 && score > primary.score * 0.34 ? group : []);
}

function detectGlazing(wall, mask, width, height, span) {
  const vertical = wall.a[0] === wall.b[0];
  const start = Math.ceil(wall.a[vertical ? 1 : 0]), end = Math.floor(wall.b[vertical ? 1 : 0]);
  const length = end - start;
  if (length < span * 0.15) return;
  const row = Math.round(wall.a[vertical ? 0 : 1]);
  const band = Math.max(5, Math.ceil(wall.thickness * 0.65), Math.ceil(span * 0.011));
  const counts = [];
  for (let along = start; along <= end; along++) {
    let count = 0;
    for (let cross = row - band; cross <= row + band; cross++) {
      if (cross >= 0 && cross < (vertical ? width : height)) count += mask[vertical ? along * width + cross : cross * width + along];
    }
    counts.push(count);
  }
  const ordered = [...counts].sort((a, b) => a - b);
  const solid = ordered[Math.floor(ordered.length * 0.73)];
  if (solid < 6) return;
  wall.thickness = Math.max(wall.thickness, solid);
  const weakLimit = Math.min(solid - 2, Math.floor(solid * 0.63));
  let from = -1;
  for (let index = 0; index <= counts.length; index++) {
    if (counts[index] <= weakLimit) {
      if (from < 0) from = index;
    } else if (from >= 0) {
      const lengthInPixels = index - from;
      const hasGlazing = counts.slice(from, index).filter(count => count >= 1).length >= lengthInPixels * 0.70;
      const begin = from / length, finish = index / length;
      if (from > 2 && index < length - 2 && lengthInPixels >= span * 0.028 && lengthInPixels <= span * 0.125 &&
        hasGlazing && !wall.openings.some(opening => opening.from < finish && opening.to > begin)) {
        wall.openings.push({ type: 'window', from: begin, to: finish });
      }
      from = -1;
    }
  }
}

function simplify(points, tolerance) {
  if (points.length < 3) return points;
  let index = 0, farthest = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const offset = segmentDistance(points[i], points[0], points.at(-1));
    if (offset > farthest) { farthest = offset; index = i; }
  }
  if (farthest <= tolerance) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)];
}

function polygonFromMask(cells, selected, width, height) {
  const edges = new Map();
  const stride = width + 1;
  const edge = (x, y, nx, ny) => edges.set(y * stride + x, ny * stride + nx);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!selected(cells[i])) continue;
      if (y === 0 || !selected(cells[i - width])) edge(x, y, x + 1, y);
      if (x === width - 1 || !selected(cells[i + 1])) edge(x + 1, y, x + 1, y + 1);
      if (y === height - 1 || !selected(cells[i + width])) edge(x + 1, y + 1, x, y + 1);
      if (x === 0 || !selected(cells[i - 1])) edge(x, y + 1, x, y);
    }
  }
  let longest = [];
  while (edges.size) {
    const first = edges.keys().next().value, path = [];
    let current = first;
    while (edges.has(current)) {
      path.push([current % stride, Math.floor(current / stride)]);
      const next = edges.get(current);
      edges.delete(current);
      current = next;
    }
    if (current === first && path.length > longest.length) longest = path;
  }
  return longest.length ? simplify([...longest, longest[0]], 2).slice(0, -1) : [];
}

export function traceEnclosures(walls, width, height) {
  const factor = Math.min(1, 450 / Math.max(width, height));
  const w = Math.ceil(width * factor) + 8, h = Math.ceil(height * factor) + 8;
  const cells = new Int32Array(w * h);
  const padding = 4;
  for (const wall of walls) {
    const count = Math.ceil(distance(wall.a, wall.b) * factor);
    const radius = Math.min(8, Math.max(2, Math.ceil(wall.thickness * factor / 2) + 1));
    for (let k = 0; k <= count; k++) {
      const t = k / (count || 1);
      const x = padding + Math.round((wall.a[0] + (wall.b[0] - wall.a[0]) * t) * factor);
      const y = padding + Math.round((wall.a[1] + (wall.b[1] - wall.a[1]) * t) * factor);
      for (let j = Math.max(0, y - radius); j <= Math.min(h - 1, y + radius); j++) {
        for (let i = Math.max(0, x - radius); i <= Math.min(w - 1, x + radius); i++) cells[j * w + i] = -1;
      }
    }
  }
  const queue = new Int32Array(cells.length);
  function fill(start, id) {
    let end = 1, offset = 0, xSum = 0, ySum = 0;
    queue[0] = start;
    cells[start] = id;
    const push = i => {
      if (cells[i] !== 0) return;
      cells[i] = id;
      queue[end++] = i;
    };
    while (offset < end) {
      const i = queue[offset++], x = i % w, y = Math.floor(i / w);
      xSum += x; ySum += y;
      if (x > 0) push(i - 1);
      if (x + 1 < w) push(i + 1);
      if (y > 0) push(i - w);
      if (y + 1 < h) push(i + w);
    }
    let anchor = [xSum / end, ySum / end];
    if (cells[Math.round(anchor[1]) * w + Math.round(anchor[0])] !== id) {
      const i = queue[Math.floor(end / 2)];
      anchor = [i % w, Math.floor(i / w)];
    }
    return { area: end, anchor };
  }
  const convert = ([x, y]) => [(x - padding) / factor, (y - padding) / factor];
  fill(0, 1);
  const enclosures = [];
  let id = 2;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== 0) continue;
    const { area, anchor } = fill(i, id);
    if (area > Math.max(22, width * height * factor * factor * 0.0016)) enclosures.push({ id, area, anchor: convert(anchor) });
    id++;
  }
  const footprint = polygonFromMask(cells, value => value !== 1, w, h).map(convert);
  const rooms = enclosures.sort((a, b) => a.anchor[1] - b.anchor[1] || a.anchor[0] - b.anchor[0])
    .map(region => ({ anchor: region.anchor, polygon: polygonFromMask(cells, value => value === region.id, w, h).map(convert) }))
    .filter(region => region.polygon.length >= 3);
  return { rooms, footprint };
}

export function analyzePlan(image, labels = []) {
  const { width, height } = image;
  const mask = inkMask(image);
  const span = Math.min(width, height);
  const allWalls = [false, true].flatMap(vertical =>
    consolidate(runsInDirection(mask, width, height, vertical, span), mask, width, height, vertical, span));
  const connected = connectedWalls(allWalls, Math.max(4, span * 0.011));
  for (const wall of connected) detectGlazing(wall, mask, width, height, span);
  const walls = connected.filter(wall => {
    const length = distance(wall.a, wall.b);
    return !connected.some(other => other !== wall && distance(other.a, other.b) > length * 1.25 &&
      Math.max(segmentDistance(wall.a, other.a, other.b), segmentDistance(wall.b, other.a, other.b)) <
        Math.max(3, (wall.thickness + other.thickness) * 0.48));
  });
  if (walls.length < 3) return { walls, rooms: [], footprint: [], detection: 'manual' };
  const traced = traceEnclosures(walls, width, height);
  const rooms = traced.rooms.map(({ polygon, anchor }, index) => {
    const matching = labels.filter(label => inside(label.point, polygon) && roomKind(label.text) !== 'room');
    const label = matching.sort((a, b) => distance(a.point, anchor) - distance(b.point, anchor))[0];
    return makeRoom(label?.text || `Room ${index + 1}`, polygon, anchor, label ? roomKind(label.text) : 'room');
  });
  const bounds = boundsOf(walls.flatMap(wall => [wall.a, wall.b]));
  const footprint = rooms.length && traced.footprint.length > 2 ? traced.footprint : rectangle(bounds);
  return { walls, rooms, footprint, detection: rooms.length ? 'automatic' : 'manual' };
}
