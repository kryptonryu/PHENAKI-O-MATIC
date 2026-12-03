import { ellipseMatrix } from './vision.mjs?lite=2';
import { STEP } from './tracking.mjs?lite=2';

const vertex = `
attribute vec2 a_vertex;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_vertex, 0., 1.);
  v_uv = (a_vertex * vec2(1., -1.) + 1.) * .5;
}`;

const fragment = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_capture;
uniform vec2 u_size, u_target, u_source, u_targetTilt, u_sourceTilt;
uniform mat2 u_inverse, u_sourceMatrix;
uniform float u_angle, u_single;

vec2 boost(vec2 point, vec2 tilt) {
  float projection = dot(point, tilt);
  float root = sqrt(1. - dot(tilt, tilt));
  return (root * point + tilt * (1. + projection / (1. + root))) / (1. + projection);
}

void main() {
  vec2 inEllipse = u_inverse * (v_uv * u_size - u_target);
  vec2 p = boost(inEllipse, -u_targetTilt);
  if (dot(inEllipse, inEllipse) > 1. || (u_single > .5 && (p.y > 0. || abs(p.x) > -p.y * .26794919))) {
    gl_FragColor = vec4(0.);
    return;
  }
  float c = cos(u_angle), s = sin(u_angle);
  vec2 flat = mat2(c, s, -s, c) * p;
  vec2 source = u_source + u_sourceMatrix * boost(flat, u_sourceTilt);
  gl_FragColor = texture2D(u_capture, source / u_size);
}`;

function compile(gl, kind, source) {
  const shader = gl.createShader(kind);
  gl.shaderSource(shader,source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

class Projector {
  constructor(width,height) {
    this.canvas = Object.assign(document.createElement('canvas'),{width,height});
    const gl = this.canvas.getContext('webgl',{alpha:true,antialias:false,preserveDrawingBuffer:true});
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    const program = gl.createProgram();
    const vs = compile(gl,gl.VERTEX_SHADER,vertex), fs = compile(gl,gl.FRAGMENT_SHADER,fragment);
    gl.attachShader(program,vs);
    gl.attachShader(program,fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program,'a_vertex');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
    this.uniforms = Object.fromEntries(['size','target','source','targetTilt','sourceTilt','inverse','sourceMatrix','angle','single','capture']
      .map(name => [name,gl.getUniformLocation(program,'u_'+name)]));
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.uniforms.capture,0);
    gl.uniform2f(this.uniforms.size,width,height);
    gl.viewport(0,0,width,height);
  }

  capture(canvas,source) {
    const {gl,uniforms:u} = this;
    const [a,b,d] = ellipseMatrix(source);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
    gl.uniform2f(u.source,source.x,source.y);
    gl.uniform2f(u.sourceTilt,source.px,source.py);
    gl.uniformMatrix2fv(u.sourceMatrix,false,[a,b,b,d]);
  }

  draw(context,target,angle,single) {
    const {gl,uniforms:u} = this;
    const [a,b,d] = ellipseMatrix(target), det = a*d-b*b;
    gl.uniform2f(u.target,target.x,target.y);
    gl.uniform2f(u.targetTilt,target.px,target.py);
    gl.uniformMatrix2fv(u.inverse,false,[d/det,-b/det,-b/det,a/det]);
    gl.uniform1f(u.angle,angle);
    gl.uniform1f(u.single,Number(single));
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    context.drawImage(this.canvas,0,0);
  }
}

export function compositor(width,height) {
  let gpu;
  try { gpu = new Projector(width,height); }
  catch { /* Canvas 2D fallback still tracks an affine ellipse. */ }
  let image, original;
  return {
    capture(canvas,pose) {
      image = canvas;
      original = pose;
      if (gpu?.gl.isContextLost()) gpu = null;
      gpu?.capture(canvas,pose);
    },
    draw(context,target,angle,single = false) {
      if (gpu && !gpu.gl.isContextLost()) { gpu.draw(context,target,angle,single); return; }
      const [a,b,d] = ellipseMatrix(target);
      const [oa,ob,od] = ellipseMatrix(original), det = oa*od-ob*ob;
      context.save();
      context.translate(target.x,target.y);
      context.transform(a,b,b,d,0,0);
      context.beginPath();
      if (single) {
        context.moveTo(0,0);
        context.arc(0,0,1,-Math.PI/2-STEP/2,-Math.PI/2+STEP/2);
        context.closePath();
      } else context.arc(0,0,1,0,Math.PI*2);
      context.clip();
      context.rotate(-angle);
      context.transform(od/det,-ob/det,-ob/det,oa/det,0,0);
      context.drawImage(image,-original.x,-original.y);
      context.restore();
    }
  };
}
