import Tesseract from 'tesseract.js';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import coreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import languageUrl from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';

export async function makeReader() {
  const absolute = path => new URL(path, window.location.href).href;
  const response = await fetch(absolute(languageUrl));
  if (!response.ok) throw new Error('The room-label reader could not load.');
  const data = new Uint8Array(await response.arrayBuffer());
  // Tesseract 7 accepts raw language bytes on load but reads the same array as
  // language names on initialization. Pass only the language codes at that stage.
  const script = `
    self.addEventListener('message', ({ data }) => {
      if (data.action === 'initialize' && Array.isArray(data.payload.langs)) {
        data.payload.langs = data.payload.langs.map(lang => typeof lang === 'string' ? lang : lang.code).join('+');
      }
    });
    importScripts(${JSON.stringify(absolute(workerUrl))});
  `;
  const loader = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
  let worker;
  try {
    worker = await Tesseract.createWorker([{ code: 'eng', data }], Tesseract.OEM.LSTM_ONLY, {
      workerPath: loader,
      workerBlobURL: false,
      corePath: coreUrl.startsWith('data:') ? `${coreUrl}#engine.js` : absolute(coreUrl),
      cacheMethod: 'none',
      errorHandler: () => {},
    });
  } finally {
    URL.revokeObjectURL(loader);
  }
  await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT });
  return {
    async read(canvas) {
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      return (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)).map(line => ({
        text: line.text.trim().replace(/\s+/g, ' '),
        point: [(line.bbox.x0 + line.bbox.x1) / 2, (line.bbox.y0 + line.bbox.y1) / 2],
      }));
    },
    close() { return worker.terminate(); },
  };
}
