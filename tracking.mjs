import { TURN, clamp, detectDiscs, ellipseMatrix, luminance, matchDisc, wrap } from './vision.mjs?lite=2';
import { describeArtwork, followArtwork, sectorEvidence } from './color-evidence.mjs';

export const COUNT = 12;
export const STEP = TURN / COUNT;

export function boost(x, y, px, py) {
  const magnitude = px*px+py*py;
  const parallel = px*x+py*y;
  const root = Math.sqrt(1-magnitude);
  const factor = 1+parallel/(1+root);
  return [(root*x+px*factor)/(1+parallel),(root*y+py*factor)/(1+parallel)];
}

function sample(gray, width, height, x, y) {
  if (x < 0 || y < 0 || x >= width-1 || y >= height-1) return 0;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x-ix, fy = y-iy, index = iy*width+ix;
  return 255 - ((gray[index]*(1-fx)+gray[index+1]*fx)*(1-fy) +
    (gray[index+width]*(1-fx)+gray[index+width+1]*fx)*fy);
}

// The concentric printed hole locates the physical center under projective tilt.
function hole(gray, width, height, pose, matrix) {
  const [a,b,d] = matrix;
  const ink = (x,y) => sample(gray,width,height,pose.x+a*x+b*y,pose.y+b*x+d*y);
  let best = {px:0,py:0,strength:0};
  const score = (x,y) => {
    const contrast = [];
    for (let i = 0; i < 8; i++) {
      const dx = Math.cos(i*TURN/8), dy = Math.sin(i*TURN/8);
      contrast.push(ink(x+dx*.024,y+dy*.024) -
        (ink(x+dx*.011,y+dy*.011)+ink(x+dx*.040,y+dy*.040))/2);
    }
    contrast.sort((a,b) => a-b);
    return (contrast[1]+contrast[2]+contrast[3]+contrast[4])/4 - Math.hypot(x,y)*32;
  };
  const consider = (px,py) => {
    if (Math.hypot(px,py) > .24) return;
    const strength = score(px,py);
    if (strength > best.strength) best = {px,py,strength};
  };
  for (let y = -.22; y <= .225; y += .016) {
    for (let x = -.22; x <= .225; x += .016) consider(x,y);
  }
  const coarse = best;
  for (let y = -.012; y <= .0121; y += .004) {
    for (let x = -.012; x <= .0121; x += .004) consider(coarse.px+x,coarse.py+y);
  }
  return best.strength > 16 ? {px:best.px,py:best.py,centerFound:true} : {px:0,py:0,centerFound:false};
}

function describe(gray,width,height,pose,matrix) {
  const [a,b,d] = matrix;
  const radial = (angle,radius) => {
    const [x,y] = boost(Math.sin(angle)*radius,-Math.cos(angle)*radius,pose.px,pose.py);
    return sample(gray,width,height,pose.x+a*x+b*y,pose.y+b*x+d*y);
  };
  // The supplied print has paired sides of each triangular notch, rather than single dark slits.
  let phase = 0, peak = -Infinity;
  for (let i = 0; i < 48; i++) {
    const offset = i*STEP/48;
    let response = 0;
    for (let j = 0; j < COUNT; j++) {
      const angle = offset+j*STEP;
      for (const [r,halfWidth] of [[.81,.018],[.87,.029],[.93,.037]]) {
        const left = radial(angle-halfWidth,r), right = radial(angle+halfWidth,r);
        response += Math.min(left,right) - (radial(angle-.075,r)+radial(angle+.075,r))/2;
      }
    }
    if (response > peak) { peak = response; phase = offset; }
  }
  const signature = [.13,.29,.45,.60,.74,.87].map(start =>
    Float32Array.from({length:144},(_,i) => {
      let sum = 0;
      for (let j = 0; j < 6; j++) sum += radial(i*TURN/144,start+j*.019);
      return sum/6;
    }));
  return { phase, notch:peak/(3*COUNT), signature };
}

export function inspectDiscs(rgb,width,height,expected,capturing,prior) {
  const colorTrack = () => {
    const match = followArtwork(rgb,width,height,prior.pattern,expected,prior.rotation);
    return match ? [{pose:match.pose,registeredAngle:match.angle}] : [];
  };
  if (!capturing && prior?.usePattern) return colorTrack();
  const gray = luminance(rgb);
  const nearby = poses => poses.filter(pose => {
      const radius = Math.max(pose.a,pose.b);
      const desired = Math.max(expected.a,expected.b);
      const delta = Math.hypot(pose.x-expected.x,pose.y-expected.y);
      return delta < desired*(capturing ? .29 : 1.3) &&
        radius > desired*(capturing ? .69 : .50) &&
        radius < desired*(capturing ? 1.24 : 1.7);
    });
  let candidates = nearby(detectDiscs(gray,width,height));
  if (!candidates.length) {
    candidates = nearby(detectDiscs(gray,width,height,rgb));
  }
  const detected = candidates.slice(0,3).map(candidate => {
    // The connected gradient contour is slightly wider than the printed rim.
    const trim = 1.25;
    const p = {...candidate,a:candidate.a-trim,b:candidate.b-trim};
    const matrix = ellipseMatrix(p);
    const pose = {...p,...hole(gray,width,height,p,matrix)};
    const result = {pose,...describe(gray,width,height,pose,matrix)};
    if (capturing) {
      const structure = result.notch > 9 ? {phase:result.phase,quality:result.notch} : sectorEvidence(rgb,width,height,pose);
      const artwork = describeArtwork(rgb,width,height,pose,structure.phase);
      const values = result.signature.flatMap(band => Array.from(band));
      const mean = values.reduce((sum,value) => sum+value,0)/values.length;
      const spread = Math.sqrt(values.reduce((sum,value) => sum+(value-mean)**2,0)/values.length);
      result.dividerPhase = structure.quality > 2.1 ? structure.phase : null;
      result.pattern = artwork.pattern;
      result.usePattern = spread < 10 && artwork.pattern.length >= 20;
    }
    return result;
  });
  if (!capturing && !detected.length && prior?.pattern?.length) return colorTrack();
  if (detected.length || !capturing) return detected;

  // With no visible edge, the user's framing fixes the circle. Require a 12-fold
  // divider pattern and artwork in the sectors before using that circle.
  const pose = {...expected,theta:0,px:0,py:0,centerFound:false};
  const structure = sectorEvidence(rgb,width,height,pose);
  if (structure.quality <= 2.1) return [];
  const artwork = describeArtwork(rgb,width,height,pose,structure.phase);
  if (artwork.sectors < 8 || artwork.pattern.length < 26) return [];
  return [{
    pose,...describe(gray,width,height,pose,ellipseMatrix(pose)),
    dividerPhase:structure.phase,pattern:artwork.pattern,usePattern:true
  }];
}

export function nearestCapture(candidates,guide) {
  const cost = ({pose,notch}) =>
    Math.hypot(pose.x-guide.x,pose.y-guide.y)/guide.a +
    Math.abs(Math.max(pose.a,pose.b)/guide.a-1)*.45 -
    Number(pose.centerFound)*.13 - clamp(notch,0,28)*.006;
  return candidates.sort((a,b) => cost(a)-cost(b))[0];
}

export function trackMatch(reference, candidates, pose, rotation) {
  let selected = null;
  for (const candidate of candidates) {
    if (candidate.registeredAngle !== undefined) {
      return {pose:candidate.pose,angle:candidate.registeredAngle,score:0};
    }
    if (reference.usePattern) continue;
    const match = matchDisc(reference.signature,candidate.signature,rotation);
    const distance = Math.hypot(candidate.pose.x-pose.x,candidate.pose.y-pose.y) / Math.max(pose.a,pose.b);
    const score = match.error + distance*.25;
    if (match.error > .93 || selected && score >= selected.score) continue;
    let angle = match.angle;
    if (reference.notch > 12 && candidate.notch > 12) {
      const notchDelta = candidate.phase-reference.phase;
      const refined = notchDelta + Math.round((angle-notchDelta)/STEP)*STEP;
      if (Math.abs(refined-angle) < .071) angle = refined;
    }
    selected = {pose:candidate.pose,angle,score};
  }
  return selected;
}

export function smoothPose(last,next,alpha) {
  const blend = (a,b) => a+(b-a)*alpha;
  const prior = ellipseMatrix(last), target = ellipseMatrix(next);
  const a = blend(prior[0],target[0]), b = blend(prior[1],target[1]), d = blend(prior[2],target[2]);
  const spread = Math.hypot(a-d,2*b);
  const oldCenter = last.centerFound && !next.centerFound;
  return {
    x:blend(last.x,next.x),y:blend(last.y,next.y),
    a:(a+d+spread)/2,b:(a+d-spread)/2,theta:Math.atan2(2*b,a-d)/2,
    px:oldCenter ? last.px*.94 : blend(last.px,next.px),
    py:oldCenter ? last.py*.94 : blend(last.py,next.py),
    centerFound:next.centerFound || oldCenter
  };
}

export function firstDrawing(reference) {
  if (reference.dividerPhase != null) return wrap(reference.dividerPhase+STEP,STEP)+STEP/2;
  return reference.notch > 9 ? wrap(reference.phase+STEP,STEP)+STEP/2 : 0;
}
