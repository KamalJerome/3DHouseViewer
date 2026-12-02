import { analyzePlan } from './detect-plan.js';

self.onmessage = ({ data: { id, image, labels } }) => {
  try {
    self.postMessage({ id, result: analyzePlan(image, labels) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
