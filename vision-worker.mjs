import { inspectDiscs } from './tracking.mjs?lite=2';

self.onmessage = ({data}) => {
  const { rgba,width,height,id,expected,capturing,prior } = data;
  const candidates = inspectDiscs(new Uint8ClampedArray(rgba),width,height,expected,capturing,prior);
  self.postMessage({id,candidates});
};
