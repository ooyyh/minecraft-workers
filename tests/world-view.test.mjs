import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, runInNewContext } from 'node:vm';
import * as THREE from 'three';

const source = readFileSync(new URL('../src/world-view.ts', import.meta.url), 'utf8');
const browserScript = runInNewContext(source.replace('export const worldViewScript =', 'const worldViewScript =') + '\nworldViewScript;');

function harness({ pointerLockError = false, webglError = false, fullscreenError = false } = {}) {
  const handlers = new Map(), intervals = new Map(), timeouts = new Map();
  const requests = [], requestOptions = [], renders = [];
  let worldHandler, controlHandler, rendererDisposed=false, observerDisconnected=false;
  let nextTimer = 0;
  const on = target => (type, listener) => {
    const key = target + ':' + type;
    handlers.set(key, [...(handlers.get(key) || []), listener]);
  };
  const off = target => (type, listener) => {
    const key=target+':'+type;
    handlers.set(key,(handlers.get(key)||[]).filter(fn=>fn!==listener));
  };
  const elements = Object.fromEntries(['radar', 'canvasWrap', 'viewStatus', 'fullscreenButton', 'app', 'viewFov', 'viewSensitivity', 'viewStats', 'viewReset'].map(id => [id, {
    id, hidden: false, textContent: '', attributes:{}, classList: { values:new Set(),toggle(name,enabled){if(enabled)this.values.add(name);else this.values.delete(name);},contains(name){return this.values.has(name);} },
    addEventListener: on(id), removeEventListener:off(id), setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];},
    getBoundingClientRect: () => ({ width: 800, height: 450 }),
  }]));
  const document = {
    hidden: false, pointerLockElement: null, activeElement: null, fullscreenElement:null, body:{style:{overflow:'auto'}},
    getElementById: id => elements[id], addEventListener: on('document'), removeEventListener:off('document'),
    querySelectorAll:()=>[], exitPointerLock(){this.pointerLockElement=null;},
    async exitFullscreen(){this.fullscreenElement=null;},
  };
  elements.canvasWrap.requestFullscreen=async()=>{if(fullscreenError)throw Error('not granted');document.fullscreenElement=elements.canvasWrap;};
  elements.radar.parentElement = elements.canvasWrap;
  elements.radar.focus = () => { document.activeElement = elements.radar; };
  elements.radar.requestPointerLock = async () => {
    if (pointerLockError) throw new Error('Pointer lock denied');
    document.pointerLockElement = elements.radar;
  };
  let world = { position: { x: 240, y: 72, z: 250, yaw: 0, pitch: 0 }, voxels: [240, 71, 251, 2], phase: 'play' };
  const window = { devicePixelRatio: 1, addEventListener: on('window'), removeEventListener:off('window') };
  class Renderer {
    constructor({ canvas }) { if(webglError)throw Error('WebGL disabled');this.domElement = canvas; }
    setPixelRatio() {}
    setSize() {}
    render(scene, camera) { renders.push({ scene, camera }); }
    dispose(){rendererDisposed=true;}
  }
  class Input {}
  const context = {
    THREE: { ...THREE, WebGLRenderer: Renderer }, document, window,
    HTMLInputElement: Input, HTMLTextAreaElement: Input, HTMLSelectElement: Input, HTMLButtonElement: Input,
    ResizeObserver: class { observe() {} disconnect(){observerDisconnected=true;} }, AbortController,
    setTimeout: fn => { const id = ++nextTimer; timeouts.set(id, fn); return id; },
    setInterval: fn => { const id = ++nextTimer; intervals.set(id, fn); return id; },
    clearTimeout: id => timeouts.delete(id), clearInterval: id => intervals.delete(id),
    requestAnimationFrame: fn => { const id = ++nextTimer; timeouts.set(id, fn); return id; },
    cancelAnimationFrame: id => timeouts.delete(id),
    fetch: async (url, options) => {
      if (url === '/api/world') return worldHandler?worldHandler(options):{ ok: true, json: async () => structuredClone(world) };
      assert.equal(url, '/api/bot/control');
      const input = JSON.parse(options.body);
      requests.push(input);
      requestOptions.push(options);
      if(controlHandler)return controlHandler(input,options);
      world.position = { ...world.position, yaw: input.yaw, pitch: input.pitch };
      return { ok: true, json: async () => ({ position: { ...world.position } }) };
    },
  };
  new Script(browserScript.replace(/^import[^\n]+\n/, '')).runInNewContext(context);
  async function settle() { for (let i = 0; i < 15; i++) await Promise.resolve(); }
  async function flush() {
    const pending = [...timeouts.values()];
    timeouts.clear();
    for (const fn of pending) fn();
    await settle();
  }
  async function emit(target, type, event = {}) {
    for (const fn of handlers.get(target + ':' + type) || []) await fn({ preventDefault() {}, ...event });
    await settle();
  }
  return {
    document, elements, requests, requestOptions, renders, Input, intervals, timeouts, emit, settle, flush,
    worldView: window.mcWorldView,
    setWorld: value => { world = value; },
    setWorldHandler:fn=>{worldHandler=fn;},setControlHandler:fn=>{controlHandler=fn;},
    get disposed(){return rendererDisposed&&observerDisconnected;},
    heartbeat: async () => { for (const fn of [...intervals.values()]) fn(); await settle(); },
  };
}

test('Three.js camera matches Minecraft yaw, pitch and strafe axes', async () => {
  for (const yaw of [0, 90, -90, -180]) {
    const h = harness();
    await h.settle();
    h.setWorld({ position: { x: 240, y: 72, z: 250, yaw, pitch: 30 }, voxels: [240, 71, 251, 2] });
    // Initialise a new view after a disconnect.
    h.setWorld({ position: null, voxels: [] }); await h.worldView.load();
    h.setWorld({ position: { x: 240, y: 72, z: 250, yaw, pitch: 30 }, voxels: [240, 71, 251, 2] });
    await h.worldView.load(); await h.flush();
    const { camera } = h.renders.at(-1);
    camera.updateMatrixWorld();
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const y = yaw * Math.PI / 180, p = Math.PI / 6;
    assert.ok(Math.abs(forward.x + Math.sin(y) * Math.cos(p)) < 1e-8);
    assert.ok(Math.abs(forward.z - Math.cos(y) * Math.cos(p)) < 1e-8);
    assert.ok(Math.abs(forward.y + Math.sin(p)) < 1e-8);
    assert.ok(Math.abs(right.x + Math.cos(y)) < 1e-8);
    assert.ok(Math.abs(right.z + Math.sin(y)) < 1e-8);
    assert.equal(camera.position.y, 73.62);
  }
});

test('mouse angles stay stable when the server echoes controls and wrap through a full turn', async () => {
  const h = harness(); await h.settle();
  await h.emit('radar', 'click'); await h.emit('document', 'pointerlockchange');
  await h.emit('document', 'mousemove', { movementX: 100, movementY: 50 });
  await h.flush(); await h.heartbeat(); await h.heartbeat();
  assert.equal(h.requests.at(-1).yaw, 16);
  assert.equal(h.requests.at(-1).pitch, 8);
  await h.worldView.load(); await h.heartbeat();
  assert.equal(h.requests.at(-1).yaw, 16);
  await h.emit('document', 'mousemove', { movementX: 2250, movementY: 0 });
  await h.flush();
  assert.equal(h.requests.at(-1).yaw, 16);
});

test('keyboard movement continues without pointer lock and keyup releases after focus changes', async () => {
  const h = harness({ pointerLockError: true }); await h.settle();
  await h.emit('radar', 'click');
  assert.match(h.elements.viewStatus.textContent, /Pointer lock denied/);
  await h.emit('document', 'keydown', { code: 'KeyW' }); await h.flush();
  assert.equal(h.requests.at(-1).forward, true);
  assert.equal(h.intervals.size, 2); // world refresh and input heartbeat
  h.document.activeElement = new h.Input();
  await h.emit('document', 'keyup', { code: 'KeyW' }); await h.flush();
  assert.equal(h.requests.at(-1).forward, false);
  assert.equal(h.intervals.size, 1);
});

test('world snapshots reuse unchanged surfaces and release only replaced geometry', async () => {
  const h = harness(); await h.settle(); await h.flush();
  const { scene } = h.renders.at(-1);
  const group = scene.children.find(child => child.isGroup);
  const previous = group.children[0];
  let geometryDisposed = false, materialDisposed = false;
  previous.geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  previous.material.addEventListener('dispose', () => { materialDisposed = true; });
  await h.worldView.load();
  assert.equal(geometryDisposed, false);
  assert.equal(materialDisposed, false);
  assert.equal(group.children[0],previous);
  h.setWorld({position:{x:240,y:72,z:250,yaw:0,pitch:0},voxels:[240,71,251,1]});
  await h.worldView.load();
  assert.equal(geometryDisposed,true);
  assert.equal(materialDisposed,false);
  assert.equal(group.children.length, 1);
  assert.equal(group.children[0].material, previous.material);
  assert.equal(h.worldView.stats.faces,6);
  h.worldView.dispose();
  assert.equal(materialDisposed,true);
  assert.equal(h.disposed,true);
  assert.equal(h.intervals.size,0);
  assert.equal(h.timeouts.size,0);
});

test('adjacent cubes cull shared faces and every triangle points outwards',async()=>{
  const h=harness();await h.settle();
  h.setWorld({position:{x:0,y:2,z:0},voxels:[0,0,0,1,1,0,0,1]});
  await h.worldView.load();await h.flush();
  assert.equal(h.worldView.stats.faces,10);
  assert.equal(h.worldView.stats.drawCalls,1);
  const geometry=h.renders.at(-1).scene.children.find(child=>child.isGroup).children[0].geometry;
  const position=geometry.getAttribute('position'),normal=geometry.getAttribute('normal');
  assert.ok(normal.array instanceof Int8Array);assert.equal(normal.normalized,true);
  assert.ok(geometry.getAttribute('color').array instanceof Uint8Array);
  for(let index=0;index<geometry.index.count;index+=3){
    const a=geometry.index.getX(index),b=geometry.index.getX(index+1),c=geometry.index.getX(index+2);
    const av=new THREE.Vector3().fromBufferAttribute(position,a);
    const ab=new THREE.Vector3().fromBufferAttribute(position,b).sub(av);
    const ac=new THREE.Vector3().fromBufferAttribute(position,c).sub(av);
    const n=new THREE.Vector3().fromBufferAttribute(normal,a);
    assert.ok(ab.cross(ac).dot(n)>0,'face triangle must use outward winding');
  }
  const bytes=Object.values(geometry.attributes).reduce((sum,attribute)=>sum+attribute.array.byteLength,0)+geometry.index.array.byteLength;
  assert.equal(h.worldView.stats.geometryBytes,bytes);
  assert.equal(bytes,840); // 10 faces × (4 vertices × 18 attribute bytes + 6 uint16 indices).
});

test('neighbor changes invalidate both sides of a chunk seam and preserve distant meshes',async()=>{
  const h=harness();await h.settle();
  const position={x:15,y:2,z:0};
  h.setWorld({position,voxels:[15,0,0,1,16,0,0,1,64,0,0,1]});
  await h.worldView.load();await h.flush();
  const group=h.renders.at(-1).scene.children.find(child=>child.isGroup);
  assert.equal(h.worldView.stats.faces,16);assert.equal(group.children.length,3);
  const [left,right,distant]=group.children;let leftDisposed=false,rightDisposed=false;
  left.geometry.addEventListener('dispose',()=>{leftDisposed=true;});right.geometry.addEventListener('dispose',()=>{rightDisposed=true;});
  h.setWorld({position,voxels:[15,0,0,1,64,0,0,1]});await h.worldView.load();
  assert.equal(h.worldView.stats.faces,12);assert.equal(leftDisposed,true);assert.equal(rightDisposed,true);
  assert.ok(group.children.includes(distant));
});

test('coordinate tint adds stable subtle block separation without additional draw calls',async()=>{
  const h=harness();await h.settle();
  const voxels=[];for(let x=0;x<8;x++)voxels.push(x,0,0,1);
  h.setWorld({position:{x:0,y:2,z:0},voxels});await h.worldView.load();await h.flush();
  const group=h.renders.at(-1).scene.children.find(child=>child.isGroup),mesh=group.children[0];
  const geometry=mesh.geometry,position=geometry.getAttribute('position'),normal=geometry.getAttribute('normal'),color=geometry.getAttribute('color');
  const values=new Set(),base=new THREE.Color(0x92958f).r;
  for(let i=0;i<position.count;i++)if(normal.getY(i)===1){
    const value=color.getX(i);values.add(value);
    assert.ok(value>=base*.96-1/255&&value<=base*1.04+1/255);
  }
  assert.ok(values.size>1);assert.equal(h.worldView.stats.drawCalls,1);
  await h.worldView.load();assert.equal(group.children[0],mesh);
});

test('empty voxel snapshot removes old meshes instead of fabricating chunk columns',async()=>{
  const h=harness();await h.settle();await h.flush();
  const group=h.renders.at(-1).scene.children.find(child=>child.isGroup);
  let disposed=false;group.children[0].geometry.addEventListener('dispose',()=>{disposed=true;});
  h.setWorld({voxels:[],chunks:[{x:0,z:0,step:4,heights:Array(16).fill(70),blocks:Array(16).fill(2)}]});
  await h.worldView.load();
  assert.equal(group.children.length,0);assert.equal(disposed,true);assert.equal(h.worldView.stats.blocks,0);
});

test('metadata renders lower and upper slabs, snow layers and straight stair treads',async()=>{
  const h=harness();await h.settle();
  const position={x:0,y:2,z:0};
  const single=async(id,meta)=>{
    h.setWorld({position,voxels:[0,0,0,id],voxelStates:[id<<4|meta]});
    await h.worldView.load();await h.flush();
    const geometry=h.renders.at(-1).scene.children.find(child=>child.isGroup).children[0].geometry;
    geometry.computeBoundingBox();return geometry;
  };
  let geometry=await single(44,0);assert.equal(geometry.boundingBox.min.y,0);assert.equal(geometry.boundingBox.max.y,.5);
  const lower=geometry;let disposed=false;lower.addEventListener('dispose',()=>{disposed=true;});
  geometry=await single(44,8);assert.equal(geometry.boundingBox.min.y,.5);assert.equal(geometry.boundingBox.max.y,1);assert.equal(disposed,true);
  geometry=await single(78,0);assert.equal(geometry.boundingBox.max.y,1/8);
  geometry=await single(78,5);assert.equal(geometry.boundingBox.max.y,6/8);
  geometry=await single(53,0);
  let positionAttribute=geometry.getAttribute('position');
  const top=[];for(let i=0;i<positionAttribute.count;i++)if(positionAttribute.getY(i)===1)top.push(positionAttribute.getX(i));
  assert.equal(Math.min(...top),.5);assert.equal(Math.max(...top),1);
  geometry=await single(53,1);positionAttribute=geometry.getAttribute('position');
  const opposite=[];for(let i=0;i<positionAttribute.count;i++)if(positionAttribute.getY(i)===1)opposite.push(positionAttribute.getX(i));
  assert.equal(Math.min(...opposite),0);assert.equal(Math.max(...opposite),.5);
});

test('a partial slab does not hide the exposed upper face of its full-cube neighbor',async()=>{
  const h=harness();await h.settle();
  h.setWorld({position:{x:0,y:2,z:0},voxels:[0,0,0,1,1,0,0,44],voxelStates:[16,44<<4]});
  await h.worldView.load();await h.flush();
  assert.equal(h.worldView.stats.faces,11);
  const geometry=h.renders.at(-1).scene.children.find(child=>child.isGroup).children[0].geometry;
  const position=geometry.getAttribute('position'),normal=geometry.getAttribute('normal');let upperSide=false;
  for(let i=0;i<position.count;i++)if(position.getX(i)===1&&position.getY(i)===1&&normal.getX(i)===1)upperSide=true;
  assert.equal(upperSide,true);
});

test('door halves share orientation and opening the bottom invalidates the top mesh shape',async()=>{
  const h=harness();await h.settle();const position={x:0,y:2,z:0};
  const door=async(meta)=>{
    h.setWorld({position,voxels:[0,0,0,64,0,1,0,64],voxelStates:[64<<4|meta,64<<4|8]});
    await h.worldView.load();await h.flush();
    const geometry=h.renders.at(-1).scene.children.find(child=>child.isGroup).children[0].geometry;
    geometry.computeBoundingBox();return geometry.boundingBox;
  };
  let box=await door(0);assert.equal(box.max.x,3/16);assert.equal(box.max.z,1);assert.equal(box.max.y,2);
  box=await door(4);assert.equal(box.max.x,1);assert.equal(box.min.z,13/16);assert.equal(box.max.y,2);
});

test('server position sequence updates force view orientation and are echoed on controls',async()=>{
  const h=harness();await h.settle();
  h.setWorld({position:{x:1,y:72,z:0,yaw:0,pitch:0},positionSequence:1,voxels:[]});await h.worldView.load();
  await h.emit('radar','click');await h.emit('document','pointerlockchange');
  await h.emit('document','mousemove',{movementX:100,movementY:0});await h.flush();
  assert.equal(h.requests.at(-1).yaw,16);assert.equal(h.requests.at(-1).positionSequence,1);
  h.setWorld({position:{x:100,y:72,z:0,yaw:90,pitch:30},positionSequence:2,voxels:[]});await h.worldView.load();await h.flush();
  let camera=h.renders.at(-1).camera;assert.ok(Math.abs(camera.rotation.y-Math.PI/2)<1e-8);assert.ok(Math.abs(camera.rotation.x+Math.PI/6)<1e-8);
  await h.emit('document','mousemove',{movementX:0,movementY:0});await h.flush();
  assert.equal(h.requests.at(-1).yaw,90);assert.equal(h.requests.at(-1).pitch,30);assert.equal(h.requests.at(-1).positionSequence,2);
  h.setControlHandler(async()=>({ok:true,json:async()=>({position:{x:200,y:72,z:0,yaw:-90,pitch:0},positionSequence:3})}));
  await h.emit('document','mousemove',{movementX:5,movementY:0});await h.flush();await h.flush();
  camera=h.renders.at(-1).camera;assert.equal(camera.position.x,200);assert.ok(Math.abs(camera.rotation.y-3*Math.PI/2)<1e-8);
  h.setWorld({position:{x:1,y:72,z:0,yaw:0,pitch:0},positionSequence:1,voxels:[]});await h.worldView.load();await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,200);
});

test('new server teleport wins even when world fetch started before a control position update',async()=>{
  const h=harness();await h.settle();
  h.elements.radar.focus();
  h.setWorld({position:{x:0,y:72,z:0,yaw:0,pitch:0},positionSequence:1,voxels:[]});await h.worldView.load();
  let resolve;h.setWorldHandler(()=>new Promise(done=>{resolve=done;}));const pending=h.worldView.load();
  h.setControlHandler(async()=>({ok:true,json:async()=>({position:{x:1,y:72,z:0,yaw:0,pitch:0},positionSequence:1})}));
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  resolve({ok:true,json:async()=>({position:{x:100,y:72,z:0,yaw:90,pitch:0},positionSequence:2,voxels:[]})});
  await pending;await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,100);assert.ok(Math.abs(h.renders.at(-1).camera.rotation.y-Math.PI/2)<1e-8);
});

test('idle pointer lock does not generate heartbeat requests and alias release preserves movement',async()=>{
  const h=harness();await h.settle();
  await h.emit('radar','click');await h.emit('document','pointerlockchange');
  await h.heartbeat();await h.heartbeat();
  assert.equal(h.requests.length,0);assert.equal(h.intervals.size,1);
  await h.emit('document','keydown',{code:'KeyW'});await h.emit('document','keydown',{code:'ArrowUp'});await h.flush();
  assert.equal(h.requests.at(-1).forward,true);
  await h.emit('document','keyup',{code:'KeyW'});await h.flush();
  assert.equal(h.requests.at(-1).forward,true);
  await h.emit('document','keyup',{code:'ArrowUp'});await h.flush();
  assert.equal(h.requests.at(-1).forward,false);assert.equal(h.intervals.size,1);
});

test('hidden document sends neutral keepalive and blocks later keyboard input',async()=>{
  const h=harness();await h.settle();
  h.elements.radar.focus();
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  h.document.hidden=true;await h.emit('document','visibilitychange');
  assert.equal(h.requests.at(-1).forward,false);assert.equal(h.requestOptions.at(-1).keepalive,true);
  const count=h.requests.length;
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  assert.equal(h.requests.length,count);assert.equal(h.intervals.size,1);
});

test('hiding immediately after keyup flushes the pending release instead of cancelling it',async()=>{
  const h=harness();await h.settle();
  h.elements.radar.focus();
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  await h.emit('document','keyup',{code:'KeyW'});
  h.document.hidden=true;await h.emit('document','visibilitychange');
  assert.equal(h.requests.at(-1).forward,false);assert.equal(h.requestOptions.at(-1).keepalive,true);
});

test('dispose queues a final neutral control after an in-flight movement request',async()=>{
  const h=harness();await h.settle();let resolve;
  h.elements.radar.focus();
  h.setControlHandler(()=>new Promise(done=>{resolve=done;}));
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  assert.equal(h.requests.length,1);
  h.worldView.dispose();
  h.setControlHandler(null);resolve({ok:true,json:async()=>({position:{x:999,y:72,z:250}})});
  await h.settle();
  assert.equal(h.requests.length,2);assert.equal(h.requests.at(-1).forward,false);
  assert.equal(h.requestOptions.at(-1).keepalive,true);assert.equal(h.disposed,true);
});

test('world responses cannot replace a newer control position',async()=>{
  const h=harness();await h.settle();let resolve;
  h.elements.radar.focus();
  h.setWorldHandler(()=>new Promise(done=>{resolve=done;}));
  const pending=h.worldView.load();
  h.setControlHandler(async()=>({ok:true,json:async()=>({position:{x:250,y:72,z:250,yaw:0,pitch:0}})}));
  await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  resolve({ok:true,json:async()=>({position:{x:240,y:72,z:250,yaw:0,pitch:0},voxels:[]})});
  await pending;await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,250);
});

test('reactivation starts a fresh world request even while the aborted request unwinds',async()=>{
  const h=harness();await h.settle();let resolve,oldSignal;
  h.setWorldHandler(options=>{oldSignal=options.signal;return new Promise(done=>{resolve=done;});});
  const pending=h.worldView.load();h.worldView.setActive(false);
  assert.equal(oldSignal.aborted,true);
  h.setWorldHandler(null);h.setWorld({position:{x:300,y:72,z:250},voxels:[]});
  h.worldView.setActive(true);await h.settle();await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,300);
  resolve({ok:true,json:async()=>({position:{x:100,y:72,z:250},voxels:[]})});
  await pending;await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,300);
});

test('view controls clamp FOV and WebGL failure leaves a usable no-op API',async()=>{
  const h=harness();await h.settle();await h.flush();
  h.elements.viewFov.value='200';await h.emit('viewFov','input');await h.flush();
  assert.equal(h.renders.at(-1).camera.fov,100);
  await h.emit('viewReset','click');await h.flush();assert.equal(h.renders.at(-1).camera.fov,70);
  const failed=harness({webglError:true});await failed.worldView.load();failed.worldView.setActive(true);failed.worldView.dispose();
  assert.match(failed.elements.viewStatus.textContent,/WebGL/);assert.equal(failed.intervals.size,0);
});

test('movement requires canvas focus or pointer lock rather than a generic page focus',async()=>{
  const h=harness();await h.settle();
  for(const element of [null,h.document.body,new h.Input()]){
    h.document.activeElement=element;await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  }
  assert.equal(h.requests.length,0);assert.equal(h.intervals.size,1);
  h.elements.radar.focus();await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  assert.equal(h.requests.at(-1).forward,true);
});

test('rejected native fullscreen falls back to page fullscreen and restores on Escape or button exit',async()=>{
  const h=harness({fullscreenError:true});await h.settle();
  await h.emit('fullscreenButton','click');
  assert.equal(h.elements.canvasWrap.attributes['data-page-fullscreen'],'true');
  assert.equal(h.document.body.style.overflow,'hidden');assert.equal(h.elements.fullscreenButton.textContent,'退出全屏');
  await h.emit('document','fullscreenchange');
  assert.equal(h.elements.canvasWrap.classList.contains('fullscreen'),true);assert.equal(h.elements.fullscreenButton.textContent,'退出全屏');
  await h.emit('document','keydown',{code:'Escape'});
  assert.equal(h.elements.canvasWrap.attributes['data-page-fullscreen'],undefined);assert.equal(h.document.body.style.overflow,'auto');
  assert.equal(h.elements.canvasWrap.classList.contains('fullscreen'),false);assert.equal(h.elements.fullscreenButton.textContent,'全屏');
  await h.emit('fullscreenButton','click');await h.emit('fullscreenButton','click');
  assert.equal(h.elements.canvasWrap.attributes['data-page-fullscreen'],undefined);assert.equal(h.document.body.style.overflow,'auto');
});

test('deactivation and disposal clean up page fullscreen without overriding native fullscreen',async()=>{
  const h=harness({fullscreenError:true});await h.settle();await h.emit('fullscreenButton','click');
  h.worldView.setActive(false);assert.equal(h.document.body.style.overflow,'auto');assert.equal(h.elements.canvasWrap.attributes['data-page-fullscreen'],undefined);
  h.worldView.setActive(true);await h.settle();await h.emit('fullscreenButton','click');
  h.worldView.dispose();assert.equal(h.document.body.style.overflow,'auto');assert.equal(h.elements.canvasWrap.attributes['data-page-fullscreen'],undefined);
  const native=harness();await native.settle();await native.emit('fullscreenButton','click');
  assert.equal(native.document.fullscreenElement,native.elements.canvasWrap);assert.equal(native.elements.fullscreenButton.textContent,'退出全屏');
  assert.equal(native.elements.canvasWrap.attributes['data-page-fullscreen'],undefined);assert.equal(native.document.body.style.overflow,'auto');
  await native.emit('fullscreenButton','click');assert.equal(native.document.fullscreenElement,null);assert.equal(native.elements.fullscreenButton.textContent,'全屏');
});

test('stopped world suppresses movement and cleanup controls and resets the teleport sequence',async()=>{
  const h=harness({fullscreenError:true});await h.settle();
  h.setWorld({phase:'play',positionSequence:3,position:{x:50,y:72,z:0,yaw:45,pitch:0},voxels:[]});await h.worldView.load();
  h.setWorld({phase:'stopped',positionSequence:3,position:null,voxels:[]});await h.worldView.load();
  h.elements.radar.focus();await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  await h.emit('fullscreenButton','click');await h.emit('document','keydown',{code:'Escape'});
  h.document.activeElement=h.document.body;await h.emit('document','focusin');
  assert.equal(h.requests.length,0);
  h.setWorld({phase:'play',positionSequence:1,position:{x:100,y:72,z:0,yaw:90,pitch:0},voxels:[]});await h.worldView.load();await h.flush();
  assert.equal(h.renders.at(-1).camera.position.x,100);assert.ok(Math.abs(h.renders.at(-1).camera.rotation.y-Math.PI/2)<1e-8);
  h.elements.radar.focus();await h.emit('document','keydown',{code:'KeyW'});await h.flush();
  assert.equal(h.requests.at(-1).positionSequence,1);assert.equal(h.requests.at(-1).forward,true);
});
