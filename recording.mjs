const MP4_TYPES = [
  'video/mp4;codecs=avc1.42001f',
  'video/mp4;codecs=avc1.4d0028',
  'video/mp4;codecs=avc1',
  'video/mp4'
];

export function recordingSupported(canvas) {
  return !!canvas.captureStream && typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' &&
    MP4_TYPES.some(type => MediaRecorder.isTypeSupported(type));
}

export function isH264Mp4(buffer) {
  const view = new DataView(buffer);
  const group = new Set(['moov','trak','mdia','minf','stbl']);
  let mp4 = false, avc = false;
  function boxes(start,end,depth) {
    if (depth > 8) return;
    for (let at = start; at+8 <= end;) {
      const type = String.fromCharCode(...new Uint8Array(buffer,at+4,4));
      let length = view.getUint32(at), header = 8;
      if (length === 1 && at+16 <= end) {
        length = Number(view.getBigUint64(at+8));
        header = 16;
      }
      if (!length) length = end-at;
      if (length < header || at+length > end) return;
      if (depth === 0 && type === 'ftyp') mp4 = true;
      if (depth === 6 && (type === 'avc1' || type === 'avc3')) avc = true;
      if (group.has(type)) boxes(at+header,at+length,depth+1);
      if (type === 'stsd' && depth === 5) boxes(at+header+8,at+length,depth+1);
      at += length;
    }
  }
  boxes(0,buffer.byteLength,0);
  return mp4 && avc;
}

export function beginRecording(canvas, finished) {
  const stream = canvas.captureStream(30);
  for (const type of MP4_TYPES) {
    if (!MediaRecorder.isTypeSupported(type)) continue;
    try {
      const recorder = new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:3_000_000});
      const chunks = [];
      let failed = false;
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { failed = true; };
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        const clip = new Blob(chunks,{type:'video/mp4'});
        try { finished(!failed && isH264Mp4(await clip.arrayBuffer()) ? clip : null); }
        catch { finished(null); }
      };
      recorder.start(500);
      return recorder;
    } catch {
      // Some browsers only accept their generic MP4 MIME type.
    }
  }
  stream.getTracks().forEach(track => track.stop());
  return null;
}
