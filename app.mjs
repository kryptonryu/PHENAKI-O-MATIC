import { COUNT, STEP, firstDrawing, inspectDiscs, nearestCapture, smoothPose, trackMatch } from './tracking.mjs?lite=2';
import { compositor } from './projection.mjs?lite=2';
import { beginRecording, recordingSupported } from './recording.mjs';

const $ = id => document.getElementById(id);
const app = document.querySelector('.app'), video = $('camera'), screen = $('screen');
const ctx = screen.getContext('2d',{alpha:false});
const width = screen.width, height = screen.height;
const guide = {x:width/2,y:height/2,a:width*.4,b:width*.4,theta:0,px:0,py:0};
const sample = canvas(384,480), frozen = canvas(width,height);
const sampleCtx = sample.getContext('2d',{willReadFrequently:true});
const draw = compositor(width,height);
const minLoading = 840, maxLoading = 2450, fps = 12;
const recordingLimit = 60000;
const canRecord = recordingSupported(screen);
let state = 'idle', mode = 'live', stream = null, cameraRequest = 0;
let worker, job = null, nextJob = 0, captureToken = 0, captureTimer, captureStart, due;
let reference = null, pose = null, rotation = 0, seenAt = -Infinity, sampledAt = -Infinity, beganAt = 0;
let recorder = null, recordStarted = 0, saving = false, clipUrl = null;

function canvas(w,h) {
  return Object.assign(document.createElement('canvas'),{width:w,height:h});
}

function sendStatus(text) {
  const status = $('status');
  if (status.textContent !== text) status.textContent = text;
}

function controls() {
  const isView = state === 'view', isLoading = state === 'loading';
  app.dataset.state = state;
  app.dataset.mode = mode;
  $('guide').hidden = isView || isLoading;
  $('loading').hidden = !isLoading;
  $('enable').hidden = state !== 'idle' && state !== 'requesting';
  $('enable').disabled = state === 'requesting';
  $('anima').hidden = state !== 'align' && !isLoading;
  $('anima').disabled = isLoading;
  $('captureControls').hidden = isView;
  $('viewControls').hidden = !isView;
  $('live').setAttribute('aria-pressed',mode === 'live');
  $('single').setAttribute('aria-pressed',mode === 'single');
  const running = !!recorder && !saving;
  $('record').disabled = saving || !canRecord;
  $('record').setAttribute('aria-pressed',running);
  $('record').querySelector('b').textContent = running ? '녹화 종료' : saving ? '저장 준비 중' : '화면 녹화';
  $('record').title = canRecord ? '최대 60초 · MP4(H.264) · 음성 없음' : '이 브라우저는 MP4(H.264) 화면 녹화를 지원하지 않습니다.';
  $('recording').hidden = !running;
  $('save').hidden = !clipUrl;
  if (clipUrl) $('save').href = clipUrl;
}

function align(text = '원판을 원형 틀에 맞추고 ANIMA!를 누르세요.') {
  clearTimeout(captureTimer);
  captureToken++;
  job = null;
  due = null;
  reference = null;
  pose = null;
  rotation = 0;
  state = 'align';
  mode = 'live';
  sendStatus(text);
  controls();
}

function releaseCamera(message) {
  cameraRequest++;
  align();
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  if (recorder) stopRecording();
  state = 'idle';
  sendStatus(message);
  controls();
}

async function startCamera() {
  if (state !== 'idle') return;
  if (!navigator.mediaDevices?.getUserMedia) {
    sendStatus('HTTPS 주소를 지원 브라우저에서 열어 카메라를 켜 주세요.');
    return;
  }
  const request = ++cameraRequest;
  let next;
  state = 'requesting';
  sendStatus('카메라 권한을 허용해 주세요.');
  controls();
  try {
    next = await navigator.mediaDevices.getUserMedia({
      audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960}}
    });
    if (request !== cameraRequest) { next.getTracks().forEach(track => track.stop()); return; }
    stream = next;
    video.srcObject = next;
    next.getVideoTracks().forEach(track => track.addEventListener('ended',() => {
      if (stream === next) releaseCamera('카메라 연결이 끊겼습니다. 다시 켜 주세요.');
    }));
    await video.play();
    if (request === cameraRequest) align();
  } catch (error) {
    if (request !== cameraRequest) return;
    releaseCamera(error.name === 'NotAllowedError' ?
      '브라우저 설정에서 카메라를 허용한 뒤 다시 시도하세요.' :
      '카메라를 열 수 없습니다. 연결 상태를 확인해 주세요.');
  }
}

function cover(context,source,outWidth,outHeight) {
  const w = source.videoWidth, h = source.videoHeight;
  const k = Math.max(outWidth/w,outHeight/h);
  context.drawImage(source,(w-outWidth/k)/2,(h-outHeight/k)/2,outWidth/k,outHeight/k,0,0,outWidth,outHeight);
}

function nativePoses(candidates,ratio) {
  return candidates.map(candidate => {
    const {x,y,a,b,...rest} = candidate.pose;
    return {...candidate,pose:{...rest,x:x/ratio,y:y/ratio,a:a/ratio,b:b/ratio}};
  });
}

function inspect(capturing) {
  if (job) return;
  if (capturing) sampleCtx.drawImage(frozen,0,0,sample.width,sample.height);
  else cover(sampleCtx,video,sample.width,sample.height);
  const ratio = sample.width/width;
  const expected = capturing ? guide : pose;
  const scaled = {...expected,x:expected.x*ratio,y:expected.y*ratio,a:expected.a*ratio,b:expected.b*ratio};
  const prior = capturing ? null : {pattern:reference.pattern,usePattern:reference.usePattern,rotation};
  const rgba = sampleCtx.getImageData(0,0,sample.width,sample.height).data;
  const request = {id:++nextJob,token:captureToken,capturing,ratio};
  if (worker) {
    job = request;
    worker.postMessage({id:request.id,rgba:rgba.buffer,width:sample.width,height:sample.height,expected:scaled,capturing,prior},[rgba.buffer]);
  } else {
    accept(request,inspectDiscs(rgba,sample.width,sample.height,scaled,capturing,prior));
  }
}

try {
  worker = new Worker('./vision-worker.mjs?lite=2',{type:'module'});
  worker.onmessage = ({data}) => {
    if (!job || job.id !== data.id) return;
    const current = job;
    job = null;
    accept(current,data.candidates);
  };
  worker.onerror = () => {
    const capturing = state === 'loading';
    worker.terminate();
    worker = null;
    job = null;
    if (capturing) inspect(true);
  };
} catch { /* Synchronous analysis is used when a worker cannot be created. */ }

function accept(request,results) {
  if (request.token !== captureToken) return;
  const candidates = nativePoses(results,request.ratio);
  if (request.capturing && state === 'loading') {
    const best = nearestCapture(candidates,guide);
    due = {best,at:Math.max(captureStart+minLoading,performance.now())};
    return;
  }
  if (!reference || state !== 'view') return;
  const next = trackMatch(reference,candidates,pose,rotation);
  if (!next) return;
  const now = performance.now();
  const alpha = now-seenAt > 280 ? 1 : .83;
  pose = smoothPose(pose,next.pose,alpha);
  rotation += (next.angle-rotation)*alpha;
  seenAt = now;
}

function takePicture() {
  if (state !== 'align' || !video.videoWidth || video.readyState < 2) return;
  captureToken++;
  state = 'loading';
  captureStart = performance.now();
  cover(frozen.getContext('2d'),video,width,height);
  sendStatus('원판을 확인하고 있습니다.');
  controls();
  captureTimer = setTimeout(() => {
    if (state === 'loading') align('원판을 찾지 못했습니다. 테두리 전체를 틀 안에 맞춰 다시 촬영하세요.');
  },maxLoading);
  inspect(true);
}

function finishCapture(best,now) {
  if (!best) {
    align('원판을 찾지 못했습니다. 테두리 전체를 틀 안에 맞춰 다시 촬영하세요.');
    return;
  }
  clearTimeout(captureTimer);
  due = null;
  reference = best;
  pose = best.pose;
  rotation = 0;
  seenAt = now;
  sampledAt = -Infinity;
  beganAt = now;
  draw.capture(frozen,pose);
  state = 'view';
  sendStatus(canRecord ? '원판을 감상하거나 화면을 녹화하세요.' : '감상할 수 있습니다. 이 브라우저는 MP4(H.264) 녹화를 지원하지 않습니다.');
  controls();
}

function render(now) {
  requestAnimationFrame(render);
  if (document.hidden) return;
  if (due && now >= due.at) finishCapture(due.best,now);
  const cameraReady = !!stream && video.readyState >= 2 && !!video.videoWidth;
  ctx.fillStyle = '#211b2c';
  ctx.fillRect(0,0,width,height);
  if (state === 'loading') ctx.drawImage(frozen,0,0);
  else if (cameraReady && (state !== 'view' || mode === 'live')) cover(ctx,video,width,height);
  if (state === 'view' && reference) {
    if (cameraReady && now-sampledAt > 70 && !job) {
      sampledAt = now;
      inspect(false);
    }
    const frame = Math.floor(Math.max(0,now-beganAt)*fps/1000)%COUNT;
    if (mode === 'single') {
      const radius = Math.min(height*.79,width*.82/(2*Math.sin(STEP/2)));
      draw.draw(ctx,{x:width/2,y:height/2+radius*.50,a:radius,b:radius,theta:0,px:0,py:0},
        firstDrawing(reference)+frame*STEP,true);
    } else if (cameraReady && now-seenAt < 330) {
      draw.draw(ctx,pose,frame*STEP-rotation);
    }
    if (!recorder && !saving) {
      if (mode === 'live' && now-seenAt >= 330) sendStatus('원판을 다시 카메라 안에 넣어 주세요.');
      else sendStatus(canRecord ? '원판을 감상하거나 화면을 녹화하세요.' :
        '감상할 수 있습니다. 이 브라우저는 MP4(H.264) 녹화를 지원하지 않습니다.');
    }
  }
  if (recorder && !saving) {
    const elapsed = Math.floor((now-recordStarted)/1000);
    $('timer').textContent = '00:' + String(Math.min(elapsed,59)).padStart(2,'0');
    if (now-recordStarted >= recordingLimit) stopRecording();
  }
}

function stopRecording() {
  if (!recorder || saving) return;
  saving = true;
  if (recorder.state !== 'inactive') recorder.stop();
  controls();
}

function record() {
  if (recorder) { stopRecording(); return; }
  if (state !== 'view' || !canRecord || saving) return;
  try {
    recorder = beginRecording(screen,clip => {
      recorder = null;
      saving = false;
      if (clip) {
        if (clipUrl) URL.revokeObjectURL(clipUrl);
        clipUrl = URL.createObjectURL(clip);
      }
      controls();
      $('recordMessage').textContent = clip ? 'MP4(H.264) 영상이 준비되었습니다.' : 'MP4(H.264) 녹화에 실패했습니다. 브라우저 또는 기기를 확인하세요.';
    });
  } catch { recorder = null; }
  if (!recorder) {
    $('recordMessage').textContent = '이 기기에서 MP4(H.264) 녹화를 시작할 수 없습니다.';
    return;
  }
  $('recordMessage').textContent = '';
  recordStarted = performance.now();
  $('timer').textContent = '00:00';
  controls();
}

$('enable').onclick = startCamera;
$('anima').onclick = takePicture;
$('reanima').onclick = () => { if (recorder) stopRecording(); align(); };
$('record').onclick = record;
for (const key of ['live','single']) $(key).onclick = () => { mode = key; controls(); };
function resumePrompt() {
  if (stream || state === 'requesting') releaseCamera('카메라를 다시 켜고 원판을 촬영하세요.');
}
document.addEventListener('visibilitychange',() => { if (document.hidden) resumePrompt(); });
window.addEventListener('pagehide',resumePrompt);
controls();
requestAnimationFrame(render);
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('./sw.js').catch(() => {});
