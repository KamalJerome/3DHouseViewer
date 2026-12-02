import { boundsOf, clamp, distance, polygonArea, wallSegments } from './plan-geometry.js';

const el = id => document.getElementById(id);
const svg = (tag, attributes = {}) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};
const coords = polygon => polygon.map(p => p.join(',')).join(' ');
const names = { exterior: 'Exterior', dollhouse: 'Dollhouse', plan: 'Plan', walk: 'Walk' };
const meters = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const area = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const roomColors = {
  room: '#788d99', bedroom: '#b38f77', living: '#8b9a74', kitchen: '#c1a46f', bathroom: '#79a0a8',
  dining: '#b68d6c', study: '#a38aa3', hall: '#92988f', closet: '#a19686', utility: '#9aada5',
  garage: '#969b9d', terrace: '#b38e71', garden: '#8a9e6a',
};

export function download(href, name) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

function makeMap(level, viewer) {
  const bounds = boundsOf(level.outline);
  const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
  const margin = Math.max(width, height, 1) * 0.085;
  const diagram = svg('svg', {
    viewBox: [bounds.left - margin, bounds.top - margin, width + 2 * margin, height + 2 * margin].join(' '),
    role: 'group', 'aria-label': `${level.name} plan`,
  });
  diagram.append(svg('polygon', { points: coords(level.outline), class: 'map-outline' }));
  const items = new Map();
  for (const room of level.rooms) {
    const polygon = svg('polygon', { points: coords(room.polygon), class: 'map-room', fill: roomColors[room.type],
      'aria-label': room.name, role: 'button', tabindex: '0' });
    const title = svg('title');
    title.textContent = room.name;
    polygon.append(title);
    polygon.addEventListener('click', () => viewer.focusRoom(viewer.floor, room));
    polygon.addEventListener('keydown', event => {
      if (['Enter', ' '].includes(event.key)) { event.preventDefault(); viewer.focusRoom(viewer.floor, room); }
    });
    diagram.append(polygon);
    items.set(room, polygon);
  }
  for (const wall of level.walls.flatMap(item => wallSegments(item))) {
    diagram.append(svg('line', { x1: wall.a[0], y1: wall.a[1], x2: wall.b[0], y2: wall.b[1],
      'stroke-width': Math.max(wall.thickness, margin * 0.075), class: 'map-wall' }));
  }
  for (const stair of level.stairs) {
    diagram.append(svg('line', { x1: stair.a[0], y1: stair.a[1], x2: stair.b[0], y2: stair.b[1], class: 'map-stair',
      'stroke-width': stair.width * 0.17, 'stroke-dasharray': `${stair.width * 0.18} ${stair.width * 0.13}` }));
  }
  for (const room of level.rooms) {
    const extent = boundsOf(room.polygon);
    const size = Math.min(Math.max(width, height) * 0.04, (extent.right - extent.left) / Math.max(3, room.name.length * 0.65));
    const label = svg('text', { x: room.anchor[0], y: room.anchor[1], 'font-size': size, class: 'map-label', dy: '0.35em' });
    label.textContent = room.name;
    diagram.append(label);
  }
  const marker = svg('g', { class: 'map-marker' });
  marker.append(svg('path', { d: `M0 0 L${-margin * 0.49} ${-margin * 0.88} Q0 ${-margin * 1.26} ${margin * 0.49} ${-margin * 0.88} Z` }),
    svg('circle', { cx: 0, cy: 0, r: margin * 0.172 }));
  diagram.append(marker);
  el('minimap').replaceChildren(diagram);
  return { marker, items, bounds };
}

export function bindViewerUI(viewer) {
  const controller = new AbortController(), options = { signal: controller.signal };
  const screen = el('viewer-screen');
  const model = viewer.model;
  const panel = el('viewer-panel');
  const roomCard = el('room-card');
  const help = el('help');
  const cutSlider = el('wall-cut');
  const sunSlider = el('sun');
  const roomButtons = new Map();
  let minimap, messageTimer;
  const handle = (id, type, fn) => el(id).addEventListener(type, fn, options);
  const on = (name, fn) => viewer.addEventListener(name, event => fn(event.detail), options);
  const modes = [...screen.querySelectorAll('[data-mode]')];
  const levelButtons = model.levels.map((level, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = level.name;
    button.addEventListener('click', () => viewer.setFloor(index));
    return button;
  });
  el('level-list').replaceChildren(...levelButtons);
  el('scene-name').textContent = viewer.house.name;
  const width = model.bounds.right - model.bounds.left, depth = model.bounds.bottom - model.bounds.top;
  el('scene-meta').textContent = `${viewer.house.estimated ? 'Approx. ' : ''}${meters.format(width)} × ${meters.format(depth)} m · ${viewer.house.floors.length} ${viewer.house.floors.length === 1 ? 'floor' : 'floors'}${viewer.house.roof ? ' + roof' : ''}`;
  cutSlider.max = String(Math.ceil((model.height + 0.15) * 20) / 20);
  cutSlider.value = cutSlider.max;
  sunSlider.value = '15.5';
  el('sun-value').textContent = '3:30 PM';
  el('show-labels').checked = true;
  el('show-furniture').checked = true;
  el('rotate').checked = false;
  screen.classList.remove('controls-hidden');
  el('ui-btn').setAttribute('aria-pressed', 'false');
  el('ui-btn').setAttribute('aria-label', 'Hide controls');
  el('ui-btn').title = 'Hide controls';
  el('viewer-message').hidden = true;
  panel.classList.remove('expanded');
  el('sheet-toggle').setAttribute('aria-expanded', 'false');

  function selectRoom(room) {
    roomCard.hidden = !room || viewer.mode === 'walk';
    for (const [item, button] of roomButtons) button.setAttribute('aria-current', String(item === room));
    for (const [item, polygon] of minimap.items) polygon.classList.toggle('active', item === room);
    if (!room) return;
    const bounds = boundsOf(room.polygon);
    el('room-name').textContent = room.name;
    const fields = [
      ['Level', viewer.level.name],
      ['Size', `${meters.format(bounds.right - bounds.left)} × ${meters.format(bounds.bottom - bounds.top)} m`],
      ['Area', `${area.format(polygonArea(room.polygon))} m²`],
      ['Finish', room.finish],
    ];
    el('room-info').replaceChildren(...fields.map(([term, value]) => {
      const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = term; dd.textContent = value; row.append(dt, dd);
      return row;
    }));
    roomButtons.get(room)?.scrollIntoView({ block: 'nearest' });
  }

  function fillLevel(index) {
    const level = model.levels[index];
    levelButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    el('walk-level').textContent = level.name;
    el('room-list').replaceChildren();
    roomButtons.clear();
    if (!level.rooms.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No rooms on this level.';
      el('room-list').append(empty);
    }
    for (const room of level.rooms) {
      const button = document.createElement('button');
      button.type = 'button';
      const dot = document.createElement('span'), name = document.createElement('span'), size = document.createElement('small');
      dot.className = 'room-dot'; dot.style.background = roomColors[room.type];
      name.textContent = room.name;
      size.textContent = `${area.format(polygonArea(room.polygon))} m²`;
      button.append(dot, name, size);
      button.addEventListener('click', () => viewer.focusRoom(index, room));
      roomButtons.set(room, button);
      el('room-list').append(button);
    }
    minimap = makeMap(level, viewer);
    selectRoom(viewer.selected);
  }

  function showMode(mode) {
    screen.dataset.view = mode;
    screen.setAttribute('aria-label', `${names[mode]} view`);
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    el('walk-hud').hidden = mode !== 'walk';
    cutSlider.disabled = mode === 'walk';
    roomCard.hidden = mode === 'walk' || !viewer.selected;
  }

  function showCut(value) {
    cutSlider.value = Number.isFinite(value) ? String(value) : cutSlider.max;
    el('cut-value').textContent = Number.isFinite(value) ? `${meters.format(value)} m above ground` : 'Full house';
  }

  function showHeading({ x, z, angle, room }) {
    const bounds = minimap.bounds;
    minimap.marker.setAttribute('transform', `translate(${clamp(x, bounds.left, bounds.right)} ${clamp(z, bounds.top, bounds.bottom)}) rotate(${angle})`);
    if (viewer.mode === 'walk') el('walk-space').textContent = room?.name ?? 'Circulation';
  }

  function showMessage(content, duration = 4400) {
    const message = el('viewer-message');
    clearTimeout(messageTimer);
    message.replaceChildren(content);
    message.hidden = false;
    messageTimer = setTimeout(() => { message.hidden = true; }, duration);
  }

  on('mode', showMode);
  on('floor', fillLevel);
  on('room', selectRoom);
  on('cut', showCut);
  on('frame', showHeading);
  on('message', showMessage);
  showMode(viewer.mode);
  fillLevel(viewer.floor);
  showCut(viewer.cut);
  showHeading(viewer.heading());
  for (const button of modes) button.addEventListener('click', () => viewer.setMode(button.dataset.mode), options);
  for (const button of screen.querySelectorAll('[data-angle]')) button.addEventListener('click', () => viewer.angle(button.dataset.angle), options);
  handle('wall-cut', 'input', () => viewer.setCut(cutSlider.valueAsNumber >= Number(cutSlider.max) - 0.01 ? Infinity : cutSlider.valueAsNumber));
  handle('sun', 'input', () => {
    const hour = sunSlider.valueAsNumber, minutes = Math.round((hour % 1) * 60);
    el('sun-value').textContent = `${Math.floor(hour) % 12 || 12}:${String(minutes).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
    viewer.setSun(hour);
  });
  for (const [id, property] of [['show-labels', 'labels'], ['show-furniture', 'furniture'], ['rotate', 'rotate']]) {
    handle(id, 'change', event => { viewer[property] = event.target.checked; viewer.syncVisibility(); });
  }
  handle('sheet-toggle', 'click', event => event.target.setAttribute('aria-expanded', String(panel.classList.toggle('expanded'))));
  handle('ui-btn', 'click', event => {
    const hidden = screen.classList.toggle('controls-hidden'), button = event.currentTarget;
    button.setAttribute('aria-pressed', String(hidden));
    button.setAttribute('aria-label', hidden ? 'Show controls' : 'Hide controls');
    button.title = hidden ? 'Show controls' : 'Hide controls';
    if (hidden) { panel.classList.remove('expanded'); el('sheet-toggle').setAttribute('aria-expanded', 'false'); }
  });
  handle('shot-btn', 'click', () => {
    const slug = viewer.house.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'house';
    const filename = `${slug}-${viewer.mode}.png`;
    const png = viewer.screenshot();
    const link = document.createElement('a');
    link.href = png;
    link.download = filename;
    link.textContent = 'Download PNG';
    showMessage(link, 10000);
    link.click();
  });
  handle('close-room', 'click', () => viewer.clearRoom());
  handle('walk-room', 'click', () => viewer.setMode('walk', { room: viewer.selected }));
  handle('exit-walk', 'click', () => viewer.setMode('dollhouse'));
  handle('help-btn', 'click', () => { help.showModal(); el('help-btn').setAttribute('aria-expanded', 'true'); });
  handle('help-close', 'click', () => help.close());
  handle('help', 'close', () => el('help-btn').setAttribute('aria-expanded', 'false'));
  window.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest?.('input, textarea, select') || help.open) return;
    const key = event.key.toLowerCase();
    const mode = Object.keys(names)[Number(key) - 1];
    if (mode) viewer.setMode(mode);
    else if (key === 'pageup' || key === 'pagedown') {
      event.preventDefault();
      viewer.setFloor(viewer.floor + (key === 'pageup' ? 1 : -1));
    } else if (key === 'escape') {
      if (viewer.mode === 'walk') viewer.setMode('dollhouse');
      else viewer.clearRoom();
    } else {
      const toggle = { l: 'show-labels', f: 'show-furniture', r: 'rotate' }[key];
      if (toggle) el(toggle).click();
    }
  }, options);
  return () => {
    controller.abort();
    clearTimeout(messageTimer);
    if (help.open) help.close();
  };
}
