export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const interpolate = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const clamp = (number, low, high) => Math.max(low, Math.min(number, high));

export function projection(point, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  return clamp(((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
}

export function segmentDistance(point, a, b) {
  return distance(point, interpolate(a, b, projection(point, a, b)));
}

export function polygonArea(polygon) {
  return Math.abs(polygon.reduce((area, [x, z], index) => {
    const [nx, nz] = polygon[(index + 1) % polygon.length];
    return area + x * nz - z * nx;
  }, 0)) / 2;
}

export function boundsOf(points) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const [x, z] of points) {
    bounds.left = Math.min(bounds.left, x);
    bounds.right = Math.max(bounds.right, x);
    bounds.top = Math.min(bounds.top, z);
    bounds.bottom = Math.max(bounds.bottom, z);
  }
  return bounds;
}

export function rectangle({ left, top, right, bottom }) {
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

export function inside(point, polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, az] = polygon[i], [bx, bz] = polygon[j];
    if ((az > point[1]) !== (bz > point[1]) && point[0] < (bx - ax) * (point[1] - az) / (bz - az) + ax) hit = !hit;
  }
  return hit;
}

export const ROOM_TYPES = {
  room: ['Room', 'Light oak'],
  living: ['Living room', 'Light oak'],
  dining: ['Dining room', 'Light oak'],
  bedroom: ['Bedroom', 'Light oak'],
  kitchen: ['Kitchen', 'Porcelain tile'],
  bathroom: ['Bathroom', 'Stone tile'],
  study: ['Study', 'Light oak'],
  hall: ['Hall', 'Porcelain tile'],
  closet: ['Closet', 'Light oak'],
  utility: ['Utility', 'Porcelain tile'],
  garage: ['Garage', 'Concrete'],
  terrace: ['Terrace', 'Terracotta pavers'],
  garden: ['Garden', 'Grass'],
};

export function makeRoom(name, polygon, anchor, type = 'room') {
  return { name, polygon, anchor, type, finish: ROOM_TYPES[type][1] };
}

export function roomKind(text) {
  const rules = [
    ['bedroom', /\b(?:bed(?:\s*room)?|guest|master|primary suite)\b/i],
    ['bathroom', /\b(?:bath(?:\s*room)?|toilet|wc|powder|ensuite)\b/i],
    ['kitchen', /\b(?:kitchen|pantry)\b/i],
    ['living', /\b(?:living|lounge|drawing|family)\b/i],
    ['dining', /\bdining\b/i],
    ['study', /\b(?:study|office|library)\b/i],
    ['hall', /\b(?:hall(?:way)?|lobby|corridor|foyer|entry|passage)\b/i],
    ['closet', /\b(?:closet|dressing|wardrobe)\b/i],
    ['utility', /\b(?:utility|laundry|storage)\b/i],
    ['garage', /\b(?:garage|carport|parking)\b/i],
    ['terrace', /\b(?:terrace|balcony|porch|patio|deck)\b/i],
    ['garden', /\b(?:garden|courtyard|lawn)\b/i],
  ];
  return rules.find(([, pattern]) => pattern.test(text))?.[0] ?? 'room';
}

function remainingSpans(start, end, from, to) {
  return [[start, Math.min(end, from)], [Math.max(start, to), end]].filter(([a, b]) => b > a);
}

export function trimWall(wall, from, to, minimumLength) {
  const length = distance(wall.a, wall.b);
  return remainingSpans(0, 1, from, to)
    .filter(([start, end]) => (end - start) * length >= minimumLength)
    .map(([start, end]) => {
      const span = end - start;
      const openings = wall.openings.flatMap(opening => {
        const left = Math.max(start, opening.from), right = Math.min(end, opening.to);
        return left < right ? [{ ...opening, from: (left - start) / span, to: (right - start) / span }] : [];
      });
      return { ...wall, a: interpolate(wall.a, wall.b, start), b: interpolate(wall.a, wall.b, end), openings };
    });
}

export function fillWallSpan(wall, from, to) {
  return wall.openings.flatMap(opening => remainingSpans(opening.from, opening.to, from, to)
    .map(([left, right]) => ({ ...opening, from: left, to: right })));
}

export function solidParts(wall, minGap = 0) {
  const parts = [];
  let start = 0;
  for (const opening of [...wall.openings].sort((a, b) => a.from - b.from)) {
    if (opening.from > start + minGap) parts.push([start, opening.from]);
    start = Math.max(start, opening.to);
  }
  if (start < 1 - minGap) parts.push([start, 1]);
  return parts;
}

export function wallSegments(wall, passDoors = false) {
  const openings = passDoors ? wall.openings.filter(({ type }) => type === 'door') : wall.openings;
  return solidParts({ ...wall, openings }).map(([from, to]) => ({
    a: interpolate(wall.a, wall.b, from),
    b: interpolate(wall.a, wall.b, to),
    thickness: wall.thickness,
  }));
}
