import { traceEnclosures } from './detect-plan.js';
import { boundsOf, clamp, distance, fillWallSpan, inside, interpolate, makeRoom, projection, rectangle, ROOM_TYPES, segmentDistance, trimWall } from './plan-geometry.js';
import { draftBounds, floorName } from './plan-files.js';

const el = id => document.getElementById(id);
const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const FIT_ZOOM = ZOOM_LEVELS.indexOf(1);
const MIN_WALL_LENGTH = 0.021;
const tips = {
  select: 'Select a room, wall, opening, or staircase to edit it.',
  wall: 'Drag to draw a wall segment or fill part of an opening. Hold Shift to keep the line level or vertical.',
  trim: 'Drag along a wall to remove just that section.',
  door: 'Drag along a wall to set the width of a door opening.',
  window: 'Drag along a wall to set the width of a window opening.',
  room: 'Drag across a room to add a rectangular area. Choose its name and type after drawing.',
  stair: 'Drag from the bottom to the top of the stair. The stair leads to the next level.',
  outline: 'Click the corners of the floor outline. Press Enter or double-click to finish.',
  erase: 'Click a wall, opening, room, or stair to remove it.',
  pan: 'Drag to move around the plan.',
};

export class Editor {
  constructor() {
    this.board = el('planboard');
    this.canvas = el('editor-canvas');
    this.context = this.canvas.getContext('2d');
    this.history = new WeakMap();
    this.tool = 'select';
    this.index = 0;
    this.outline = [];
    this.selection = null;
    this.showSource = true;
    this.zoomIndex = FIT_ZOOM;
    this.bind();
    new ResizeObserver(() => this.sizePlan()).observe(this.board, { box: 'border-box' });
  }

  get floor() { return this.draft.floors[this.index]; }

  get ratio() {
    const bounds = draftBounds(this.floor);
    return this.floor.ratio && this.floor.width === this.floor.originalWidth ? this.floor.ratio :
      (this.floor.width || this.draft.floors[0].width || 12) / Math.max(bounds.right - bounds.left, 1);
  }

  setDraft(draft, append = false) {
    if (append && this.draft) {
      const index = this.draft.floors.length;
      this.draft.floors.push(...draft.floors.map((floor, offset) => ({ ...floor, name: floorName(index + offset) })));
      this.setFloor(index);
    } else {
      this.draft = draft;
      this.history = new WeakMap();
      this.setFloor(0);
    }
  }

  setFloor(index) {
    this.index = index;
    this.outline = [];
    this.drag = null;
    this.selection = null;
    this.render();
  }

  bind() {
    document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => {
      this.tool = button.dataset.tool;
      this.outline = [];
      this.drag = null;
      this.refreshTool();
      this.draw();
    }));
    el('plan-zoom-out').addEventListener('click', () => this.setZoom(this.zoomIndex - 1));
    el('plan-zoom-in').addEventListener('click', () => this.setZoom(this.zoomIndex + 1));
    el('plan-zoom-fit').addEventListener('click', () => this.setZoom(FIT_ZOOM, false));
    el('plan-image-toggle').addEventListener('change', event => {
      this.showSource = event.target.checked;
      this.draw();
    });
    el('undo').addEventListener('click', () => this.undo());
    el('project-name').addEventListener('input', event => { this.draft.name = event.target.value; });
    el('floor-name').addEventListener('input', event => {
      this.floor.name = event.target.value;
      this.renderLevels();
    });
    for (const [id, property] of [['floor-width', 'width'], ['floor-height', 'height'], ['offset-x', 'offsetX'], ['offset-z', 'offsetZ']]) {
      el(id).addEventListener('input', event => {
        const input = event.target, value = input.valueAsNumber;
        if (Number.isFinite(value) && (!input.min || value >= Number(input.min)) && (!input.max || value <= Number(input.max))) {
          this.floor[property] = value;
        } else if (property === 'width' && input.value === '') this.floor.width = null;
      });
      el(id).addEventListener('change', event => {
        const input = event.target, value = input.valueAsNumber;
        if (!Number.isFinite(value)) {
          if (property === 'width') this.floor.width = null;
          else input.value = this.floor[property];
          return;
        }
        const next = clamp(value, input.min ? Number(input.min) : -1000, input.max ? Number(input.max) : 1000);
        this.floor[property] = next;
        input.value = next;
      });
    }
    el('roof-toggle').addEventListener('change', event => { this.draft.roof = event.target.checked; });
    el('move-floor-up').addEventListener('click', () => this.moveFloor(-1));
    el('move-floor-down').addEventListener('click', () => this.moveFloor(1));
    el('remove-floor').addEventListener('click', () => {
      if (this.draft.floors.length <= 1) return;
      this.draft.floors.splice(this.index, 1);
      this.setFloor(Math.min(this.index, this.draft.floors.length - 1));
    });
    el('retrace').addEventListener('click', () => this.retrace());
    this.canvas.addEventListener('pointerdown', event => this.start(event));
    this.canvas.addEventListener('pointermove', event => this.move(event));
    this.canvas.addEventListener('pointerup', event => this.finish(event));
    const cancelDrag = event => {
      if (this.drag?.pointerId !== event.pointerId) return;
      this.drag = null;
      this.draw();
    };
    this.canvas.addEventListener('pointercancel', cancelDrag);
    this.canvas.addEventListener('lostpointercapture', cancelDrag);
    this.canvas.addEventListener('dblclick', () => { if (this.tool === 'outline') this.finishOutline(); });
    this.canvas.addEventListener('keydown', event => {
      if (event.key === 'Enter' && this.tool === 'outline') this.finishOutline();
      if (event.key === 'Escape') {
        this.outline = [];
        this.drag = null;
        this.selection = null;
        this.updateSelection();
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        this.deleteSelection();
      }
      if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        this.undo();
      }
    });
  }

  moveFloor(direction) {
    const target = this.index + direction;
    if (!this.draft.floors[target]) return;
    [this.draft.floors[this.index], this.draft.floors[target]] = [this.draft.floors[target], this.draft.floors[this.index]];
    this.setFloor(target);
  }

  renderLevels() {
    el('review-floors').replaceChildren(...this.draft.floors.map((floor, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = floor.name.trim() || floorName(index);
      button.setAttribute('aria-pressed', String(index === this.index));
      button.addEventListener('click', () => this.setFloor(index));
      return button;
    }));
    el('move-floor-up').disabled = this.index === 0;
    el('move-floor-down').disabled = this.index === this.draft.floors.length - 1;
    el('remove-floor').disabled = this.draft.floors.length <= 1;
  }

  render() {
    const floor = this.floor;
    const sameFloor = floor === this.renderedFloor;
    this.renderedFloor = floor;
    this.canvas.width = floor.imageWidth;
    this.canvas.height = floor.imageHeight;
    this.setZoom(sameFloor ? this.zoomIndex : FIT_ZOOM, sameFloor);
    el('project-name').value = this.draft.name;
    el('floor-name').value = floor.name;
    el('floor-width').value = floor.width == null ? '' : Number(floor.width.toFixed(3));
    el('floor-height').value = floor.height;
    el('offset-x').value = floor.offsetX;
    el('offset-z').value = floor.offsetZ;
    el('roof-toggle').checked = this.draft.roof;
    el('plan-image-toggle').disabled = !floor.source;
    el('review-error').hidden = true;
    this.renderLevels();
    this.refreshTool();
    this.updateSelection();
  }

  refreshTool() {
    for (const button of document.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === this.tool));
    this.board.dataset.tool = this.tool;
    el('tool-help').textContent = tips[this.tool];
  }

  setZoom(index, keepCenter = true) {
    this.zoomIndex = clamp(index, 0, ZOOM_LEVELS.length - 1);
    el('plan-zoom-value').value = `${ZOOM_LEVELS[this.zoomIndex] * 100}%`;
    el('plan-zoom-out').disabled = this.zoomIndex === 0;
    el('plan-zoom-in').disabled = this.zoomIndex === ZOOM_LEVELS.length - 1;
    this.sizePlan(keepCenter);
  }

  sizePlan(keepCenter = true) {
    const board = this.board;
    if (!this.draft || !board.clientWidth || !board.clientHeight) return;
    const { width, height } = this.canvas;
    const bounds = board.getBoundingClientRect();
    const center = () => [bounds.left + board.clientLeft + board.clientWidth / 2,
      bounds.top + board.clientTop + board.clientHeight / 2];
    const [x, y] = center();
    const anchor = keepCenter ? this.point({ clientX: x, clientY: y }) : [width / 2, height / 2];
    const sheetStyle = getComputedStyle(this.canvas.parentElement);
    const availableWidth = board.clientWidth - 2 * parseFloat(sheetStyle.paddingLeft);
    const availableHeight = board.offsetHeight - 2 * board.clientTop - 2 * parseFloat(sheetStyle.paddingTop);
    const scale = Math.max(0.01, Math.min(1, availableWidth / width, availableHeight / height)) * ZOOM_LEVELS[this.zoomIndex];
    this.canvas.style.width = `${width * scale}px`;
    this.canvas.style.height = `${height * scale}px`;
    const rect = this.canvas.getBoundingClientRect();
    const [cx, cy] = center();
    board.scrollLeft += rect.left + clamp(anchor[0], 0, width) * rect.width / width - cx;
    board.scrollTop += rect.top + clamp(anchor[1], 0, height) * rect.height / height - cy;
  }

  refreshCounts() {
    const { walls, rooms } = this.floor;
    const openings = walls.reduce((sum, wall) => sum + wall.openings.length, 0);
    const review = this.floor.detection === 'manual' ? ' · Trace missing geometry over the source image.' : ' · Check the overlay before opening in 3D.';
    el('review-summary').textContent = `${walls.length} walls · ${openings} openings · ${rooms.length} rooms${review}`;
    el('undo').disabled = !this.history.get(this.floor)?.length;
  }

  remember() {
    const { walls, rooms, footprint, stairs, detection } = this.floor;
    const history = this.history.get(this.floor) || [];
    history.push(structuredClone({ walls, rooms, footprint, stairs, detection }));
    if (history.length > 35) history.shift();
    this.history.set(this.floor, history);
  }

  undo() {
    const previous = this.history.get(this.floor)?.pop();
    if (!previous) return;
    Object.assign(this.floor, previous);
    this.selection = null;
    this.updateSelection();
  }

  retrace() {
    if (!this.floor.walls.length) {
      this.error('Draw enclosing walls to detect rooms.');
      return;
    }
    const { rooms, footprint } = traceEnclosures(this.floor.walls, this.floor.imageWidth, this.floor.imageHeight);
    if (!rooms.length) {
      this.error('No closed rooms were found. Connect wall ends or draw a room manually.');
      return;
    }
    this.remember();
    this.floor.rooms = rooms.map(({ polygon, anchor }, index) => {
      const previous = this.floor.rooms.find(room => inside(anchor, room.polygon) && inside(room.anchor, polygon));
      return previous ? { ...previous, polygon, anchor } : makeRoom(`Room ${index + 1}`, polygon, anchor);
    });
    this.floor.footprint = footprint;
    this.floor.detection = 'automatic';
    this.selection = null;
    this.updateSelection();
  }

  error(message) {
    el('review-error').textContent = message;
    el('review-error').hidden = false;
  }

  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return [(event.clientX - rect.left) * this.canvas.width / rect.width, (event.clientY - rect.top) * this.canvas.height / rect.height];
  }

  get tolerance() { return 9 * this.canvas.width / Math.max(this.canvas.clientWidth, 1); }

  closestWall(point) {
    return this.floor.walls.reduce((best, wall) => {
      const offset = segmentDistance(point, wall.a, wall.b);
      return offset <= Math.max(this.tolerance, wall.thickness / 2 + 3) && (!best || offset < best.offset) ? { wall, offset } : best;
    }, null)?.wall;
  }

  snapPoint(point, wall = this.closestWall(point)) {
    if (!wall) return point;
    const endpoint = distance(point, wall.a) < distance(point, wall.b) ? wall.a : wall.b;
    return distance(point, endpoint) <= this.tolerance ? endpoint : interpolate(wall.a, wall.b, projection(point, wall.a, wall.b));
  }

  pick(point) {
    const stair = this.floor.stairs.find(item => segmentDistance(point, item.a, item.b) < item.width / 2 + this.tolerance);
    if (stair) return { kind: 'stairs', item: stair };
    const wall = this.closestWall(point);
    if (wall) {
      const t = projection(point, wall.a, wall.b);
      const opening = wall.openings.find(item => t >= item.from && t <= item.to);
      return opening ? { kind: 'openings', item: opening, wall } : { kind: 'walls', item: wall };
    }
    const room = [...this.floor.rooms].reverse().find(item => inside(point, item.polygon));
    return room ? { kind: 'rooms', item: room } : null;
  }

  start(event) {
    if (event.button !== 0 || this.drag) return;
    const point = this.point(event);
    const { pointerId } = event;
    const tool = this.tool;
    el('review-error').hidden = true;
    this.canvas.focus({ preventScroll: true });
    if (tool === 'select' || tool === 'erase') {
      this.selection = this.pick(point);
      if (tool === 'erase') this.deleteSelection();
      else this.updateSelection();
      return;
    }
    if (tool === 'outline') {
      if (!this.outline.length || distance(point, this.outline.at(-1)) > this.tolerance) this.outline.push(point);
      this.draw();
      return;
    }
    if (tool === 'pan') {
      this.drag = { tool, pointerId, x: event.clientX, y: event.clientY, left: this.board.scrollLeft, top: this.board.scrollTop };
    } else {
      const needsWall = ['door', 'window', 'trim'].includes(tool);
      const wall = needsWall || tool === 'wall' ? this.closestWall(point) : null;
      if (needsWall && !wall) {
        this.error(tool === 'trim' ? 'Start the trim on a wall.' : 'Start the opening on a wall.');
        return;
      }
      const start = tool === 'wall' ? this.snapPoint(point, wall) : point;
      this.drag = { tool, pointerId, a: start, b: start, wall };
    }
    this.canvas.setPointerCapture(pointerId);
  }

  move(event) {
    const drag = this.drag;
    if (drag?.pointerId !== event.pointerId) return;
    if (drag.tool === 'pan') {
      this.board.scrollLeft = drag.left + drag.x - event.clientX;
      this.board.scrollTop = drag.top + drag.y - event.clientY;
      return;
    }
    let point = this.point(event);
    if (drag.tool === 'wall') {
      const { a } = drag;
      if (event.shiftKey) {
        point = Math.abs(point[0] - a[0]) > Math.abs(point[1] - a[1]) ? [point[0], a[1]] : [a[0], point[1]];
      } else point = this.snapPoint(point);
    }
    drag.b = point;
    this.draw();
  }

  commitWall(a, b, wall) {
    const ratio = this.ratio;
    if (distance(a, b) * ratio < MIN_WALL_LENGTH) return;
    const aligned = wall && Math.abs(
      (wall.b[0] - wall.a[0]) * (b[1] - a[1]) - (wall.b[1] - wall.a[1]) * (b[0] - a[0]),
    ) / distance(wall.a, wall.b) < 0.0001;
    let start = a;
    let openings;
    if (aligned) {
      const endOnWall = projection(b, wall.a, wall.b);
      const [from, to] = [projection(a, wall.a, wall.b), endOnWall].sort((x, y) => x - y);
      if (wall.openings.some(opening => from < opening.to && to > opening.from)) {
        openings = fillWallSpan(wall, from, to);
      }
      start = interpolate(wall.a, wall.b, endOnWall);
    }
    const addsWall = distance(start, b) * ratio >= MIN_WALL_LENGTH;
    if (openings || addsWall) this.remember();
    if (openings) wall.openings = openings;
    if (addsWall) {
      const properties = aligned ? wall : { thickness: 0.18 / ratio };
      const item = { ...properties, a: start, b, openings: [] };
      this.floor.walls.push(item);
      this.selection = { kind: 'walls', item };
    } else if (aligned) this.selection = { kind: 'walls', item: wall };
  }

  finish(event) {
    if (this.drag?.pointerId !== event.pointerId) return;
    this.move(event);
    const { a, b, wall, tool } = this.drag;
    this.drag = null;
    if (tool === 'pan') return;
    if (distance(a, b) < this.tolerance * 0.65) { this.draw(); return; }
    if (tool === 'wall') this.commitWall(a, b, wall);
    else if (wall) {
      const [from, to] = [projection(a, wall.a, wall.b), projection(b, wall.a, wall.b)].sort((x, y) => x - y);
      const span = (to - from) * distance(wall.a, wall.b);
      if (tool === 'trim') {
        if (span * this.ratio < MIN_WALL_LENGTH) { this.draw(); return; }
        this.remember();
        this.floor.walls.splice(this.floor.walls.indexOf(wall), 1, ...trimWall(wall, from, to, MIN_WALL_LENGTH / this.ratio));
        this.selection = null;
      } else {
        if (span * this.ratio < 0.2) {
          this.error('Drag farther along the wall to set the opening.');
          this.draw();
          return;
        }
        if (wall.openings.some(opening => from < opening.to && to > opening.from)) {
          this.error('Remove the overlapping opening first.');
          this.draw();
          return;
        }
        this.remember();
        const item = { from, to, type: tool };
        wall.openings.push(item);
        this.selection = { kind: 'openings', item, wall };
      }
    } else if (tool === 'room') {
      const bounds = boundsOf([a, b]);
      if (Math.min(bounds.right - bounds.left, bounds.bottom - bounds.top) < this.tolerance) { this.draw(); return; }
      this.remember();
      const item = makeRoom(`Room ${this.floor.rooms.length + 1}`, rectangle(bounds), interpolate(a, b, 0.5));
      this.floor.rooms.push(item);
      this.selection = { kind: 'rooms', item };
    } else if (tool === 'stair') {
      if (distance(a, b) * this.ratio < 0.5) { this.error('Draw a longer stair run.'); this.draw(); return; }
      this.remember();
      const item = { a, b, width: 1.05 / this.ratio };
      this.floor.stairs.push(item);
      this.selection = { kind: 'stairs', item };
    }
    this.updateSelection();
  }

  finishOutline() {
    if (this.outline.length < 3) { this.error('Choose at least three corners.'); return; }
    this.remember();
    this.floor.footprint = this.outline;
    this.outline = [];
    this.draw();
    this.refreshCounts();
  }

  deleteSelection() {
    if (!this.selection) return;
    this.remember();
    const { kind, item, wall } = this.selection;
    const list = (wall ?? this.floor)[kind];
    list.splice(list.indexOf(item), 1);
    this.selection = null;
    this.updateSelection();
  }

  updateSelection() {
    const fieldset = el('selection-fields');
    fieldset.replaceChildren();
    fieldset.hidden = !this.selection;
    this.refreshCounts();
    this.draw();
    if (!this.selection) return;
    const { item, kind } = this.selection;
    const heading = document.createElement('h2');
    heading.textContent = { rooms: 'Selected room', walls: 'Selected wall', openings: 'Selected opening', stairs: 'Selected stair' }[kind];
    fieldset.append(heading);
    const field = (caption, type, value, apply, choices = []) => {
      const label = document.createElement('label');
      label.textContent = caption;
      const input = document.createElement(type === 'select' ? 'select' : 'input');
      if (type === 'select') {
        for (const [key, name] of choices) input.add(new Option(name, key));
      } else {
        input.type = type;
        input.maxLength = 80;
        if (type === 'number') { input.min = 0.08; input.step = 0.01; }
      }
      input.value = value;
      input.addEventListener('change', () => {
        this.remember();
        apply(type === 'number' ? Number(input.value) : input.value);
        this.updateSelection();
      });
      label.append(input);
      fieldset.append(label);
    };
    if (kind === 'rooms') {
      field('Room name', 'text', item.name, value => { item.name = value.trim() || 'Room'; });
      field('Room type', 'select', item.type, value => { item.type = value; item.finish = ROOM_TYPES[value][1]; },
        Object.entries(ROOM_TYPES).map(([key, [name]]) => [key, name]));
      field('Floor finish', 'text', item.finish, value => { item.finish = value.trim() || ROOM_TYPES[item.type][1]; });
    } else if (kind === 'openings') {
      field('Type', 'select', item.type, value => { item.type = value; }, [['door', 'Door'], ['window', 'Window']]);
    } else if (kind === 'walls') {
      field('Thickness (m)', 'number', (item.thickness * this.ratio).toFixed(2), value => { item.thickness = clamp(value, 0.08, 0.65) / this.ratio; });
      field('Placement', 'select', item.exterior == null ? 'auto' : String(item.exterior), value => {
        if (value === 'auto') delete item.exterior;
        else item.exterior = value === 'true';
      }, [['auto', 'Automatic'], ['true', 'Exterior'], ['false', 'Interior']]);
    } else {
      field('Stair width (m)', 'number', (item.width * this.ratio).toFixed(2), value => { item.width = clamp(value, 0.65, 4) / this.ratio; });
      const reverse = document.createElement('button');
      reverse.type = 'button'; reverse.className = 'quiet'; reverse.textContent = 'Reverse direction';
      reverse.addEventListener('click', () => { this.remember(); [item.a, item.b] = [item.b, item.a]; this.updateSelection(); });
      fieldset.append(reverse);
    }
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'quiet'; remove.textContent = 'Remove selection';
    remove.addEventListener('click', () => this.deleteSelection());
    fieldset.append(remove);
  }

  draw() {
    if (!this.draft) return;
    const c = this.context, floor = this.floor, size = Math.max(floor.imageWidth, floor.imageHeight);
    const strokes = size / 450;
    const line = (a, b, color, width) => {
      c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.strokeStyle = color; c.lineWidth = width; c.stroke();
    };
    const shape = (points, stroke, fill, closed = true) => {
      if (!points.length) return;
      c.beginPath(); c.moveTo(...points[0]);
      for (const p of points.slice(1)) c.lineTo(...p);
      if (closed) c.closePath();
      if (fill) { c.fillStyle = fill; c.fill(); }
      if (stroke) { c.strokeStyle = stroke; c.lineWidth = strokes; c.stroke(); }
    };
    c.fillStyle = '#fbfaf6';
    c.fillRect(0, 0, floor.imageWidth, floor.imageHeight);
    if (floor.source && this.showSource) {
      c.globalAlpha = 0.53; c.drawImage(floor.source, 0, 0); c.globalAlpha = 1;
    }
    c.setLineDash([strokes * 3, strokes * 3]);
    shape(floor.footprint, '#546778');
    c.setLineDash([]);
    const selected = this.selection?.item;
    for (const room of floor.rooms) {
      shape(room.polygon, room === selected ? '#bf6338' : '#54877b', room === selected ? '#df773c46' : '#54a69322');
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `600 ${Math.round(size / 62)}px system-ui`;
      c.strokeStyle = '#fbfaf6'; c.lineWidth = strokes * 2.6;
      c.strokeText(room.name, ...room.anchor, size * 0.24);
      c.fillStyle = '#20433f'; c.fillText(room.name, ...room.anchor, size * 0.24);
    }
    c.lineCap = 'butt';
    for (const wall of floor.walls) {
      line(wall.a, wall.b, wall === selected ? '#ca5d21' : '#304d65c7', Math.max(strokes * 2, wall.thickness * 0.7));
      for (const opening of wall.openings) {
        line(interpolate(wall.a, wall.b, opening.from), interpolate(wall.a, wall.b, opening.to),
          opening === selected ? '#b03e1d' : opening.type === 'door' ? '#f3a36b' : '#62c6da', Math.max(strokes * 2.3, wall.thickness * 0.77));
      }
    }
    c.lineCap = 'round';
    for (const stair of floor.stairs) {
      line(stair.a, stair.b, stair === selected ? '#b26232' : '#8466b6', strokes * 3);
      c.fillStyle = '#704b9b';
      c.beginPath(); c.arc(...stair.b, strokes * 2.5, 0, Math.PI * 2); c.fill();
    }
    if (this.outline.length) {
      shape(this.outline, '#d2682a', null, false);
      for (const p of this.outline) {
        c.fillStyle = '#d2682a'; c.beginPath(); c.arc(...p, strokes * 2, 0, Math.PI * 2); c.fill();
      }
    }
    if (this.drag && this.drag.tool !== 'pan') {
      const { a, b, tool, wall } = this.drag;
      if (tool === 'room') shape(rectangle(boundsOf([a, b])), '#d2682a', '#d2682a27');
      else if (tool === 'wall' || tool === 'trim') {
        const ends = tool === 'trim' ? [a, b].map(point => interpolate(wall.a, wall.b, projection(point, wall.a, wall.b))) : [a, b];
        const color = tool === 'trim' ? '#ab3727' : '#e37937';
        const width = tool === 'trim' ? Math.max(wall.thickness * 0.7, strokes * 3) : strokes * 3;
        c.lineCap = 'butt';
        line(...ends, color, width);
        for (const point of ends) {
          c.fillStyle = color; c.beginPath(); c.arc(...point, this.tolerance * 0.42, 0, Math.PI * 2); c.fill();
        }
      } else if (wall) line(interpolate(wall.a, wall.b, projection(a, wall.a, wall.b)),
        interpolate(wall.a, wall.b, projection(b, wall.a, wall.b)), '#e37937', strokes * 4);
      else line(a, b, '#e37937', strokes * 3);
    }
  }
}
