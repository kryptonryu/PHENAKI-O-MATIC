export const TURN = Math.PI * 2;
export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
export const wrap = (value, period) => ((value % period) + period) % period;

export function luminance(rgba) {
  const result = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < result.length; i++) {
    const p = i * 4;
    result[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
  }
  return result;
}

function contrastAt(gray, width, height, x, y) {
  x = Math.round(x);
  y = Math.round(y);
  return x >= 0 && x < width && y >= 0 && y < height ? 255 - gray[y * width + x] : 0;
}

export function ellipseMatrix(pose) {
  const c = Math.cos(pose.theta), s = Math.sin(pose.theta);
  return [
    pose.a * c * c + pose.b * s * s,
    (pose.a - pose.b) * c * s,
    pose.a * s * s + pose.b * c * c
  ];
}

function radial(gray, width, height, pose, angle, radius, matrix) {
  const [a, b, d] = matrix;
  const x = Math.sin(angle) * radius;
  const y = -Math.cos(angle) * radius;
  return contrastAt(gray, width, height, pose.x + a * x + b * y, pose.y + b * x + d * y);
}

function contourPose(points, width) {
  let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, sumYY = 0;
  for (const index of points) {
    const x = index % width, y = (index / width) | 0;
    sumX += x; sumY += y;
    sumXX += x * x; sumXY += x * y; sumYY += y * y;
  }
  const n = points.length, mx = sumX / n, my = sumY / n;
  const xx = sumXX / n - mx * mx, xy = sumXY / n - mx * my, yy = sumYY / n - my * my;
  const theta = Math.atan2(2 * xy, xx - yy) / 2;
  const c = Math.cos(theta), s = Math.sin(theta);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const index of points) {
    const x = index % width, y = (index / width) | 0;
    const u = x * c + y * s, v = -x * s + y * c;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u);
    v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
  return { x: u * c - v * s, y: u * s + v * c, a: (u1 - u0) / 2, b: (v1 - v0) / 2, theta };
}

export function angularSignal(gray, width, height, pose, low, high, bins = 288) {
  const matrix = ellipseMatrix(pose);
  return Float32Array.from({ length: bins }, (_, i) => {
    let total = 0;
    for (let j = 0; j < 5; j++) {
      total += radial(gray, width, height, pose, i * TURN / bins, low + (high - low) * j / 4, matrix);
    }
    return total / 5;
  });
}

// The second pass uses channel gradients so that two equally bright colors can still form an edge.
function colorEdges(rgba,width,height) {
  const gradients = new Uint8Array(width*height);
  const counts = new Uint32Array(256);
  const row = width*4;
  for (let y = 2; y < height-2; y++) {
    for (let x = 2; x < width-2; x++) {
      const p = (y*width+x)*4;
      let strength = 0;
      for (let c = p; c < p+3; c++) {
        const dx = (rgba[c+8-row]-rgba[c-8-row]) + 2*(rgba[c+8]-rgba[c-8]) + (rgba[c+8+row]-rgba[c-8+row]);
        const dy = (rgba[c+2*row-4]-rgba[c-2*row-4]) + 2*(rgba[c+2*row]-rgba[c-2*row]) +
          (rgba[c+2*row+4]-rgba[c-2*row+4]);
        strength = Math.max(strength,Math.abs(dx)+Math.abs(dy));
      }
      const value = Math.min(255,strength >> 2);
      gradients[y*width+x] = value;
      counts[value]++;
    }
  }
  let noise = 0, seen = counts[0];
  const percentile = (width-4)*(height-4)*.82;
  while (noise < 255 && seen < percentile) seen += counts[++noise];
  const threshold = clamp(Math.round(noise*2.15)+3,5,30);
  return gradients.map(value => Number(value >= threshold));
}

export function detectDiscs(gray, width, height, rgba) {
  const edge = rgba ? colorEdges(rgba,width,height) : new Uint8Array(gray.length);
  if (!rgba) {
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const p = y * width + x;
        const dx = gray[p + 2] - gray[p - 2];
        const dy = gray[p + 2 * width] - gray[p - 2 * width];
        if (Math.abs(dx) + Math.abs(dy) >= 32) edge[p] = 1;
      }
    }
  }
  const candidates = [];
  const minRadius = Math.min(width, height) * .11;
  for (let start = 0; start < edge.length; start++) {
    if (!edge[start]) continue;
    const points = [start];
    edge[start] = 0;
    for (let cursor = 0; cursor < points.length; cursor++) {
      const p = points[cursor];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = p + dy * width + dx;
          if (edge[next]) { edge[next] = 0; points.push(next); }
        }
      }
    }
    if (points.length < minRadius * 3) continue;
    const pose = contourPose(points, width);
    const { a, b, x, y, theta } = pose;
    if (Math.min(a, b) < minRadius || Math.min(a, b) / Math.max(a, b) < .56 ||
        x < 0 || x >= width || y < 0 || y >= height) continue;
    const c = Math.cos(theta), s = Math.sin(theta);
    const covered = new Uint8Array(48);
    for (const p of points) {
      const dx = p % width - x, dy = ((p / width) | 0) - y;
      const u = (dx * c + dy * s) / a, v = (-dx * s + dy * c) / b;
      if (Math.abs(Math.hypot(u, v) - 1) < .097) {
        covered[Math.floor(wrap(Math.atan2(v, u), TURN) / TURN * covered.length)] = 1;
      }
    }
    const coverage = covered.reduce((sum, value) => sum + value, 0) / covered.length;
    if (coverage < .8) continue;
    const signal = angularSignal(gray, width, height, pose, .5, .79, 96);
    const mean = signal.reduce((sum, value) => sum + value, 0) / signal.length;
    const texture = Math.sqrt(signal.reduce((sum, value) => sum + (value - mean) ** 2, 0) / signal.length);
    const score = coverage * Math.sqrt(a * b) * clamp(texture / 26, .35, 1.25);
    candidates.push({ ...pose, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.filter((candidate, index) => !candidates.slice(0, index).some(other =>
    Math.hypot(candidate.x - other.x, candidate.y - other.y) < Math.min(candidate.a, other.a) * .34
  )).slice(0, 5);
}

export function matchDisc(reference, current, previous = 0) {
  const length = reference[0].length;
  const standardized = source => {
    const values = source.flatMap(ring => Array.from(ring));
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const scale = Math.max(12, Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length));
    return values.map(value => (value - mean) / scale);
  };
  const a = standardized(reference), b = standardized(current);
  const prior = Math.round(previous * length / TURN);
  let best = { angle: previous, error: Infinity, cost: Infinity };
  for (let shift = -length / 2; shift < length / 2; shift++) {
    let error = 0;
    for (let ring = 0; ring < reference.length; ring++) {
      const offset = ring * length;
      for (let i = 0; i < length; i++) {
        error += (a[offset + i] - b[offset + wrap(i + prior + shift, length)]) ** 2;
      }
    }
    error = Math.sqrt(error / a.length);
    const cost = error + Math.abs(shift) * .005;
    if (cost < best.cost) best = { angle: (prior + shift) * TURN / length, error, cost };
  }
  return best;
}
