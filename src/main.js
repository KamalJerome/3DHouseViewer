import './style.css';
import { drawBlueprint } from './blueprint.js';
import { Editor } from './editor.js';
import { buildHouse, readPlans } from './plan-files.js';
import { polygonArea } from './plan-geometry.js';
import { bindViewerUI, download } from './viewer-ui.js';
import sampleUrl from '../public/sample-floor-plan.svg?url';

const el = id => document.getElementById(id);
const input = el('plan-files');
const editor = new Editor();
let mode = 'upload', action = 'replace', busy = false, viewer, unbindViewer;
drawBlueprint(el('blueprint'));
el('sample-plan').href = sampleUrl;

function show(next) {
  mode = next;
  for (const name of ['upload', 'review', 'viewer']) {
    el(`${name}-screen`).hidden = name !== mode;
    const step = document.querySelector(`[data-step="${name}"]`);
    if (name === mode) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  }
  el('replace-plan').hidden = mode === 'upload';
  el('edit-plan').hidden = mode !== 'viewer';
}

function closeViewer() {
  unbindViewer?.();
  viewer?.dispose();
  viewer = null;
  unbindViewer = null;
}

function planError(message) {
  const status = mode === 'upload' ? el('upload-error') : mode === 'review' ? el('review-error') : el('viewer-message');
  status.textContent = message;
  status.hidden = false;
}

async function openFiles(files, nextAction = action) {
  if (!files.length || busy) return;
  busy = true;
  const inUpload = mode === 'upload';
  const inReview = mode === 'review';
  const status = inUpload ? el('upload-status') : inReview ? el('review-summary') : el('viewer-message');
  status.hidden = false;
  if (inUpload) el('upload-error').hidden = true;
  if (inReview) el('review-error').hidden = true;
  input.disabled = true;
  el('add-floor').disabled = true;
  el('replace-plan').disabled = true;
  el('open-model').disabled = true;
  status.textContent = 'Reading your plan…';
  try {
    if (nextAction === 'append' && files.some(file => /\.json$/i.test(file.name))) {
      throw new Error('Open project JSON through Upload another plan.');
    }
    const draft = await readPlans(files, message => { status.textContent = message; });
    closeViewer();
    show('review');
    editor.setDraft(draft, nextAction === 'append');
    el('open-model').focus({ preventScroll: true });
  } catch (error) {
    if (inReview) editor.refreshCounts();
    planError(error.message || 'The plan could not be opened.');
  } finally {
    el('upload-status').hidden = true;
    input.disabled = false;
    input.value = '';
    el('add-floor').disabled = false;
    el('replace-plan').disabled = false;
    el('open-model').disabled = false;
    busy = false;
    action = 'replace';
  }
}

input.addEventListener('change', () => openFiles([...input.files]));
for (const [id, next] of [['replace-plan', 'replace'], ['add-floor', 'append']]) {
  el(id).addEventListener('click', () => { action = next; input.click(); });
}
const drop = el('drop-zone');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragging'); });
drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
drop.addEventListener('drop', event => {
  event.preventDefault();
  drop.classList.remove('dragging');
  openFiles([...event.dataTransfer.files], 'replace');
});

function getHouse() {
  for (const floor of editor.draft.floors) {
    if (floor.footprint.length < 3 && floor.rooms.length === 0 && floor.walls.length < 3) {
      throw new Error(`Draw the outline or walls for ${floor.name || 'each level'} before opening the viewer.`);
    }
  }
  const house = buildHouse(editor.draft);
  if (house.floors.some(floor => polygonArea(floor.outline) < 0.5)) throw new Error('Each level needs a floor outline with an enclosed area.');
  return house;
}

el('open-model').addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  el('open-model').disabled = true;
  el('open-model').textContent = 'Building model…';
  el('review-error').hidden = true;
  try {
    const house = getHouse();
    const { Viewer } = await import('./viewer.js');
    show('viewer');
    viewer = new Viewer(el('stage'), house, el('joystick'));
    unbindViewer = bindViewerUI(viewer);
    el('stage').focus({ preventScroll: true });
  } catch (error) {
    closeViewer();
    show('review');
    planError(error.message || 'The 3D model could not be built.');
  } finally {
    el('open-model').textContent = 'Open 3D viewer';
    el('open-model').disabled = false;
    busy = false;
  }
});

el('edit-plan').addEventListener('click', () => {
  const floor = Math.min(viewer?.floor ?? editor.index, editor.draft.floors.length - 1);
  closeViewer();
  show('review');
  editor.setFloor(floor);
  el('open-model').focus({ preventScroll: true });
});

el('save-project').addEventListener('click', () => {
  try {
    const house = getHouse();
    const url = URL.createObjectURL(new Blob([JSON.stringify(house, null, 2)], { type: 'application/json' }));
    download(url, 'house-viewer-project.json');
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { planError(error.message); }
});
