import { TURN, ellipseMatrix } from './vision.mjs?lite=2';

const COUNT = 12;
const STEP = TURN / COUNT;

function sample(rgb,width,height,x,y,c) {
  if (x < 0 || y < 0 || x >= width-1 || y >= height-1) return 0;
  const ix = x|0, iy = y|0, dx = x-ix, dy = y-iy;
  const p = (iy*width+ix)*4+c, below = p+width*4;
  return (rgb[p]*(1-dx)+rgb[p+4]*dx)*(1-dy)+(rgb[below]*(1-dx)+rgb[below+4]*dx)*dy;
}

function frameSamples(rgb,width,height,pose,rotation = 0) {
  const [a,b,d] = ellipseMatrix(pose);
  const c = Math.cos(rotation), s = Math.sin(rotation);
  const xx = a*c+b*s, xy = b*c-a*s, yx = b*c+d*s, yy = d*c-b*s;
  return (x,y,channel) => sample(rgb,width,height,pose.x+xx*x+xy*y,pose.y+yx*x+yy*y,channel);
}

const point = (angle,radius) => [Math.sin(angle)*radius,-Math.cos(angle)*radius];
const difference = (read,a,b) => [0,1,2].map(c => read(a[0],a[1],c)-read(b[0],b[1],c));
const strength = (delta) => Math.max(Math.abs(delta[0]),Math.abs(delta[1]),Math.abs(delta[2]));

export function sectorEvidence(rgb,width,height,pose) {
  const read = frameSamples(rgb,width,height,pose);
  // A radial divider can be a bright or dark line, or the seam between two colors.
  const edge = (angle,radius) => {
    const a = point(angle-.019,radius), b = point(angle,radius), c = point(angle+.019,radius);
    return Math.max(
      Math.min(strength(difference(read,b,a)),strength(difference(read,b,c))),
      strength(difference(read,a,c))*.7
    );
  };
  const shapes = [
    [[.56,0],[.68,0],[.80,0],[.91,0]],
    [[.80,.016],[.85,.027],[.90,.037],[.95,.042]]
  ];
  let best = {phase:0,quality:0,sectors:0};
  for (const shape of shapes) {
    for (let step = 0; step < 32; step++) {
      const phase = step*STEP/32;
      const support = [];
      for (let sector = 0; sector < COUNT; sector++) {
        const angle = phase+sector*STEP;
        let coherent = 0;
        for (const [radius,side] of shape) {
          const center = side ? Math.min(edge(angle-side,radius),edge(angle+side,radius)) : edge(angle,radius);
          const flank = (edge(angle-STEP*.26,radius)+edge(angle+STEP*.26,radius))*.5;
          coherent += Math.max(0,center-flank*.70);
        }
        support.push(coherent/shape.length);
      }
      const sorted = support.sort((a,b) => a-b);
      const sectors = support.filter(value => value >= 2.1).length;
      const quality = sorted.slice(2,10).reduce((sum,value) => sum+value,0)/8;
      if (sectors >= 8 && quality > best.quality) best = {phase,quality,sectors};
    }
  }
  return best;
}

export function describeArtwork(rgb,width,height,pose,phase = 0) {
  const read = frameSamples(rgb,width,height,pose);
  const pattern = [];
  let sectors = 0;
  for (let sector = 0; sector < COUNT; sector++) {
    const points = [];
    for (const offset of [.19,.31,.43,.55,.67,.79]) {
      const angle = (sector+offset)*STEP+phase;
      for (let ring = 0; ring < 13; ring++) {
        const radius = .15+ring*.057;
        const a = point(angle,radius), b = point(angle-.034,radius-.031);
        const delta = difference(read,a,b);
        const energy = strength(delta);
        if (energy >= 2.8) points.push({a,b,delta,energy});
      }
    }
    points.sort((a,b) => b.energy-a.energy);
    if (points.length >= 3) sectors++;
    // Pick separated points so a single bold stroke doesn't dominate tracking.
    const selected = [];
    for (const feature of points) {
      if (selected.some(other => Math.hypot(feature.a[0]-other.a[0],feature.a[1]-other.a[1]) < .072)) continue;
      selected.push(feature);
      if (selected.length === 5) break;
    }
    pattern.push(...selected);
  }
  return {pattern,sectors};
}

function agreement(rgb,width,height,pattern,pose,angle) {
  const read = frameSamples(rgb,width,height,pose,angle);
  let sum = 0, initial = 0, current = 0;
  for (const {a,b,delta,energy} of pattern) {
    const weight = 1/Math.max(5,energy);
    for (let c = 0; c < 3; c++) {
      const next = (read(a[0],a[1],c)-read(b[0],b[1],c))*weight;
      const original = delta[c]*weight;
      sum += next*original;
      initial += original*original;
      current += next*next;
    }
  }
  if (current < initial*.075) return 0;
  return sum/Math.sqrt(initial*current || 1);
}

export function followArtwork(rgb,width,height,pattern,prior,rotation) {
  if (pattern.length < 20) return null;
  const span = Math.max(prior.a,prior.b);
  let best = {pose:prior,angle:rotation,strength:0};
  const consider = (pose,angle) => {
    const strength = agreement(rgb,width,height,pattern,pose,angle);
    if (strength > best.strength) best = {pose,angle,strength};
  };
  for (const dx of [-.10,-.05,0,.05,.10]) {
    for (const dy of [-.10,-.05,0,.05,.10]) {
      const guess = {...prior,x:prior.x+span*dx,y:prior.y+span*dy};
      for (const angle of [-.085,0,.085]) consider(guess,rotation+angle);
    }
  }
  for (const amount of [.035,.016,.007]) {
    const pose = best.pose, angle = best.angle, distance = span*amount;
    for (const sign of [-1,1]) {
      const scale = 1+sign*amount*1.75;
      consider({...pose,x:pose.x+sign*distance},angle);
      consider({...pose,y:pose.y+sign*distance},angle);
      consider({...pose,a:pose.a*scale,b:pose.b*scale},angle);
      consider({...pose,b:pose.b*scale},angle);
      consider({...pose,theta:pose.theta+sign*amount*2.5},angle);
      consider(pose,angle+sign*amount*1.6);
    }
  }
  return best.strength >= .46 ? best : null;
}
