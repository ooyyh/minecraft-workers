export const worldViewScript = String.raw`import * as THREE from '/vendor/three.module.min.js';

(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('radar'), frame = $('canvasWrap'), label = $('viewStatus'), app = $('app');
  if (!canvas || !frame || !label || !app) return;
  const fullScreenButton = $('fullscreenButton');
  const fovInput = $('viewFov'), sensitivityInput = $('viewSensitivity'), statsLabel = $('viewStats');
  canvas.tabIndex = 0;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'low-power', stencil: false });
  } catch (error) {
    label.textContent = '无法初始化 WebGL，请启用浏览器硬件加速后重试';
    window.mcWorldView = { load: async () => {}, draw() {}, setActive() {}, dispose() {}, stats: { blocks: 0, faces: 0, drawCalls: 0 } };
    return;
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  canvas.setAttribute('aria-label', 'Minecraft 第一人称世界画面，点击锁定鼠标，Esc 释放');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9ebbc7);
  scene.fog = new THREE.Fog(0x9ebbc7, 20, 40);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 64);
  camera.rotation.order = 'YXZ';
  scene.add(new THREE.HemisphereLight(0xf0f5ed, 0x6b6659, 1.65));
  const sun = new THREE.DirectionalLight(0xfff3d8, 1.45);
  sun.position.set(-0.45, 1, -0.35);
  scene.add(sun);
  const worldGroup = new THREE.Group();
  scene.add(worldGroup);
  const colors = {
    1: 0x92958f, 2: 0x719b50, 3: 0x8a674a, 4: 0x7a807a, 5: 0xb88e58,
    7: 0x46474d, 8: 0x448cbd, 9: 0x448cbd, 10: 0xea701f, 11: 0xea701f,
    12: 0xd9c58d, 13: 0x8a8279, 17: 0x8c6844, 18: 0x54834a, 20: 0xc9e6df,
    24: 0xd6c188, 35: 0xd9d5cd, 41: 0xe8c65a, 42: 0xc9cfd0, 45: 0xae6f59,
    48: 0x778665, 49: 0x443750, 56: 0x79bac4, 73: 0x93605b, 78: 0xe5eff1,
    79: 0xa8d5d9, 80: 0xe4eff0, 95: 0xc0dce0, 98: 0x8a8a83, 102: 0xc4ded8, 155: 0xe8e2d5
  };
  const transparent = new Set([8, 9, 20, 79, 95, 102, 160]);
  const stairs = new Set([53,67,108,109,114,128,134,135,136,156,163,164,180]);
  const doors = new Set([64,71,193,194,195,196,197]);
  const fullBox = [0,0,0,1,1,1];
  const palette = new Map();
  const materials = [new THREE.MeshLambertMaterial({ vertexColors: true }), new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.65, depthWrite: false })];
  const meshes = new Map(), pressed = new Set(), pointerKeys = new Map();
  const keyMap = { KeyW:'forward', ArrowUp:'forward', KeyS:'back', ArrowDown:'back', KeyA:'left', ArrowLeft:'left', KeyD:'right', ArrowRight:'right', Space:'jump', ShiftLeft:'sneak', ShiftRight:'sneak', ControlLeft:'sprint', ControlRight:'sprint' };
  const controls = () => {
    const result = { forward:false, back:false, left:false, right:false, jump:false, sprint:false, sneak:false };
    for (const code of pressed) if (keyMap[code]) result[keyMap[code]] = true;
    for (const key of pointerKeys.values()) result[key] = true;
    return result;
  };
  const directions = [
    { n:[1,0,0], u:[0,0,-1], v:[0,1,0] }, { n:[-1,0,0], u:[0,0,1], v:[0,1,0] },
    { n:[0,1,0], u:[1,0,0], v:[0,0,-1] }, { n:[0,-1,0], u:[1,0,0], v:[0,0,1] },
    { n:[0,0,1], u:[1,0,0], v:[0,1,0] }, { n:[0,0,-1], u:[-1,0,0], v:[0,1,0] }
  ];
  let world = null, viewYaw = 0, viewPitch = 0, viewReady = false, positionSequence = null;
  let fov = 70, sensitivity = 0.16, active = !app.hidden, disposed = false, contextLost = false;
  let worldAbort = null, controlTimer = null, heartbeat = null, animationFrame = 0;
  let controlInFlight = false, controlPending = false, finalStopPending = false;
  let pageFullscreen = false, fullscreenPending = false, savedBodyOverflow = '';
  let renderWidth = 0, renderHeight = 0, lastWorldAt = 0, generation = 0, positionVersion = 0;
  let stats = { blocks:0, faces:0, drawCalls:0, geometryBytes:0 };
  const listeners = [];
  const on = (target, type, listener, options) => { if (!target) return; target.addEventListener(type, listener, options); listeners.push([target,type,listener,options]); };
  const normalizeYaw = value => ((value % 360) + 540) % 360 - 180;
  const visible = () => active && !app.hidden && !document.hidden && !disposed;
  const moving = () => Object.values(controls()).some(Boolean);

  function syncView(position, reset = false) {
    if (!position) { viewReady = false; return; }
    if (viewReady && !reset) return;
    viewYaw = normalizeYaw(Number(position.yaw) || 0);
    viewPitch = Math.max(-89, Math.min(89, Number(position.pitch) || 0));
    viewReady = true;
  }

  function syncPosition(data) {
    const sequence=Number.isSafeInteger(data.positionSequence)?data.positionSequence:null;
    if(sequence!==null&&positionSequence!==null&&sequence<positionSequence)return false;
    const reset=sequence!==null&&positionSequence!==null&&sequence!==positionSequence;
    if(sequence!==null)positionSequence=sequence;
    syncView(data.position,reset);
    return true;
  }

  function voxelsFromWorld(data) {
    const result = [];
    if (Array.isArray(data?.voxels)) {
      for (let i = 0; i + 3 < data.voxels.length && result.length < 16000; i += 4) {
        const x=data.voxels[i],y=data.voxels[i+1],z=data.voxels[i+2],id=data.voxels[i+3];
        if ([x,y,z,id].every(Number.isSafeInteger) && id > 0 && id < 4096 && Math.abs(x)<30000000 && Math.abs(z)<30000000 && y>=0 && y<256) {
          const candidate=data.voxelStates?.[i/4],state=Number.isInteger(candidate)&&candidate>=0&&(candidate>>4)===id?candidate:id<<4;
          result.push({x,y,z,id,state,size:1});
        }
      }
      return result; // Empty voxel snapshots are authoritative; never invent fallback geometry.
    }
    for (const chunk of data?.chunks || []) {
      if(!Number.isSafeInteger(chunk.x)||!Number.isSafeInteger(chunk.z))continue;
      const step = [1,2,4].includes(chunk.step)?chunk.step:1, count = 16 / step;
      for (let z=0; z<count; z++) for (let x=0; x<count; x++) {
        const index=z*count+x, y=chunk.heights?.[index], id=chunk.blocks?.[index];
        if (Number.isInteger(y) && y>=0 && y<256 && Number.isInteger(id) && id>0 && id<4096 && result.length<16000) result.push({x:chunk.x*16+x*step,y,z:chunk.z*16+z*step,id,state:id<<4,size:step});
      }
    }
    return result;
  }

  // Legacy 1.8.9 metadata selects local axis-aligned shapes; unknown blocks stay full cubes.
  function boxesFor(block,cells) {
    const {x,y,z,id,state,size}=block,meta=state&15;
    if(size!==1)return[[0,0,0,size,1,size]];
    if(id===44||id===126||id===182)return[[0,meta&8?.5:0,0,1,meta&8?1:.5,1]];
    // Snow's visible surface is one layer higher than its collision surface in Minecraft.
    if(id===78)return[[0,0,0,1,(meta+1)/8,1]];
    if(id===171)return[[0,0,0,1,1/16,1]];
    if(id===111)return[[0,0,0,1,1/64,1]];
    if(id===60)return[[0,0,0,1,15/16,1]];
    if(id===26)return[[0,0,0,1,9/16,1]];
    if(id===92)return[[(1+Math.min(meta,6)*2)/16,0,1/16,15/16,.5,15/16]];
    if(id===116)return[[0,0,0,1,.75,1]];
    if(id===54||id===130||id===146)return[[1/16,0,1/16,15/16,14/16,15/16]];
    if(id===81)return[[1/16,0,1/16,15/16,1,15/16]];
    if(id===140||id===144)return[[5/16,0,5/16,11/16,id===140?6/16:.5,11/16]];
    if([27,28,66,157,70,72,147,148,55].includes(id))return[[0,0,0,1,1/16,1]];
    if([6,31,32,37,38,39,40,59,83,104,105,115,141,142,175].includes(id))return[[6/16,0,6/16,10/16,.75,10/16]];
    if(id===50||id===75||id===76)return[[7/16,0,7/16,9/16,10/16,9/16]];
    if(stairs.has(id)){
      const upper=Boolean(meta&4),step=[0,upper?0:.5,0,1,upper?.5:1,1];
      if((meta&3)===0)step[0]=.5;if((meta&3)===1)step[3]=.5;
      if((meta&3)===2)step[2]=.5;if((meta&3)===3)step[5]=.5;
      return[[0,upper?.5:0,0,1,upper?1:.5,1],step];
    }
    if(id===96||id===167){
      if(!(meta&4))return[[0,meta&8?13/16:0,0,1,meta&8?1:3/16,1]];
      return[[[0,0,13/16,1,1,1],[0,0,0,1,1,3/16],[13/16,0,0,1,1,1],[0,0,0,3/16,1,1]][meta&3]];
    }
    if(doors.has(id)){
      const other=cells.get(x+','+(y+(meta&8?-1:1))+','+z);
      const lower=meta&8?(other?.id===id?other.state&15:0):meta;
      const upper=meta&8?meta:(other?.id===id?other.state&15:0);
      let direction=lower&3;
      if(lower&4)direction=(direction+(upper&1?1:3))&3;
      return[[[0,0,0,3/16,1,1],[0,0,0,1,1,3/16],[13/16,0,0,1,1,1],[0,0,13/16,1,1,1]][direction]];
    }
    return[fullBox];
  }

  function coversFace(box,side,other,offset) {
    const n=directions[side].n,axis=n.findIndex(value=>value!==0),positive=n[axis]>0;
    const plane=box[axis+(positive?3:0)],low=other[axis]+offset[axis],high=other[axis+3]+offset[axis];
    if(positive?low>plane||high<=plane:low>=plane||high<plane)return false;
    for(let a=0;a<3;a++)if(a!==axis&&(other[a]+offset[a]>box[a]||other[a+3]+offset[a]<box[a+3]))return false;
    return true;
  }

  function colorFor(id, side) {
    const key = id + ':' + side;
    if (palette.has(key)) return palette.get(key);
    const color = new THREE.Color(id === 2 && side !== 2 ? (side === 3 ? colors[3] : 0x6c7844) : colors[id] || 0x959981);
    palette.set(key,color);
    return color;
  }

  function blockTint(x,y,z) {
    let hash=Math.imul(x,374761393)^Math.imul(y,668265263)^Math.imul(z,1442695041);
    hash=Math.imul(hash^(hash>>>13),1274126177);hash^=hash>>>16;
    return .96+(hash>>>0)/4294967295*.08;
  }

  function rebuild() {
    const voxels = voxelsFromWorld(world), cells = new Map(), groups = new Map();
    for (const block of voxels) cells.set(block.x+','+block.y+','+block.z,block);
    for(const block of cells.values())block.boxes=boxesFor(block,cells);
    for (const block of cells.values()) {
      block.masks=[];
      for(let i=0;i<block.boxes.length;i++){
        const box=block.boxes[i];let mask=0;
        for(let side=0;side<directions.length;side++){
          const n=directions[side].n;
          const neighbor=cells.get((block.x+n[0])+','+(block.y+n[1])+','+(block.z+n[2]));
          const internal=block.boxes.some((other,index)=>index!==i&&coversFace(box,side,other,[0,0,0]));
          const external=block.size===1&&neighbor?.size===1&&(!transparent.has(neighbor.id)||neighbor.id===block.id)&&neighbor.boxes.some(other=>coversFace(box,side,other,n));
          if(!internal&&!external)mask|=1<<side;
        }
        block.masks.push(mask);
      }
      if(!block.masks.some(Boolean))continue;
      const key = Math.floor(block.x/16)+','+Math.floor(block.z/16)+','+Number(transparent.has(block.id));
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(block);
    }
    const desired = new Set();
    let faces=0, bytes=0;
    for (const [key, blocks] of groups) {
      desired.add(key);
      // Exact compact descriptors avoid hashing collisions and rebuilding unchanged vertex buffers.
      const descriptor=[];
      for(const block of blocks){
        descriptor.push(block.x,block.y,block.z,block.state,block.size,block.boxes.length);
        for(let i=0;i<block.boxes.length;i++)descriptor.push(...block.boxes[i].map(value=>value*64),block.masks[i]);
      }
      const signature=new Int32Array(descriptor);
      const old=meshes.get(key);
      if(old&&old.signature.length===signature.length&&signature.every((value,index)=>value===old.signature[index])){faces+=old.faces;bytes+=old.bytes;continue;}
      const positions=[], normals=[], colorsBuffer=[], indices=[];
      for (const block of blocks) {
        const tint=blockTint(block.x,block.y,block.z);
        for(let index=0;index<block.boxes.length;index++){
        const box=block.boxes[index],mask=block.masks[index];
        const sx=(box[3]-box[0])/2,sy=(box[4]-box[1])/2,sz=(box[5]-box[2])/2;
        const cx=block.x+(box[0]+box[3])/2,cy=block.y+(box[1]+box[4])/2,cz=block.z+(box[2]+box[5])/2;
        for (let side=0;side<directions.length;side++) {
          if(!(mask&(1<<side)))continue;
          const {n,u,v}=directions[side];
          const color=colorFor(block.id,side);
          const shade=(side===2?1:side===3?0.58:side===0||side===1?0.82:0.93)*tint;
          const vertex=positions.length/3;
          for (const [a,b] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
            positions.push(cx+(n[0]+u[0]*a+v[0]*b)*sx,cy+(n[1]+u[1]*a+v[1]*b)*sy,cz+(n[2]+u[2]*a+v[2]*b)*sz);
            normals.push(n[0]*127,n[1]*127,n[2]*127);
            colorsBuffer.push(Math.min(255,Math.round(color.r*shade*255)),Math.min(255,Math.round(color.g*shade*255)),Math.min(255,Math.round(color.b*shade*255)));
          }
          indices.push(vertex,vertex+1,vertex+2,vertex,vertex+2,vertex+3);
        }
        }
      }
      if (old) {worldGroup.remove(old.mesh);old.mesh.geometry.dispose();}
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geometry.setAttribute('normal',new THREE.Int8BufferAttribute(normals,3,true));
      geometry.setAttribute('color',new THREE.Uint8BufferAttribute(colorsBuffer,3,true));
      geometry.setIndex(indices);
      geometry.computeBoundingSphere();
      const mesh=new THREE.Mesh(geometry,materials[Number(transparent.has(blocks[0].id))]);
      mesh.renderOrder=transparent.has(blocks[0].id)?1:0;
      worldGroup.add(mesh);
      const groupFaces=indices.length/6, groupBytes=Object.values(geometry.attributes).reduce((total,attribute)=>total+attribute.array.byteLength,0)+geometry.index.array.byteLength;
      meshes.set(key,{mesh,signature,faces:groupFaces,bytes:groupBytes});
      faces+=groupFaces;bytes+=groupBytes;
    }
    for (const [key, old] of meshes) if (!desired.has(key)) { worldGroup.remove(old.mesh);old.mesh.geometry.dispose();meshes.delete(key); }
    stats={blocks:cells.size,faces,drawCalls:meshes.size,geometryBytes:bytes};
    if (statsLabel) statsLabel.textContent=stats.blocks+' 方块 · '+stats.faces+' 可见面 · '+(bytes/1048576).toFixed(1)+' MB';
    return voxels.length;
  }

  function resize() {
    const rect=canvas.getBoundingClientRect(), width=Math.max(1,Math.round(rect.width)), height=Math.max(1,Math.round(rect.height));
    if(width===renderWidth&&height===renderHeight)return;
    renderWidth=width;renderHeight=height;
    renderer.setSize(width,height,false);
    camera.aspect=width/height;camera.updateProjectionMatrix();
  }
  function draw() {
    if(!visible()||contextLost)return;
    resize();syncView(world?.position);
    const pos=world?.position, yaw=(viewReady?viewYaw:0)*Math.PI/180, pitch=(viewReady?viewPitch:0)*Math.PI/180;
    camera.position.set(pos?.x||0,(pos?.y??80)+1.62,pos?.z||0);
    camera.rotation.y=Math.PI-yaw;camera.rotation.x=-pitch;
    if(camera.fov!==fov){camera.fov=fov;camera.updateProjectionMatrix();}
    renderer.render(scene,camera);
  }
  function scheduleDraw() {
    if(animationFrame||disposed)return;
    animationFrame=requestAnimationFrame(()=>{animationFrame=0;draw();});
  }

  async function load() {
    if((worldAbort&&!worldAbort.signal.aborted)||!visible())return;
    const controller=new AbortController();worldAbort=controller;
    const epoch=generation, version=positionVersion;
    try {
      const response=await fetch('/api/world',{credentials:'same-origin',signal:controller.signal});
      if(!response.ok)throw Error('场景请求失败 '+response.status);
      const next=await response.json();
      if(epoch!==generation||controller.signal.aborted||!visible())return;
      if(next.phase&&next.phase!=='play'){viewReady=false;positionSequence=null;}
      const nextSequence=Number.isSafeInteger(next.positionSequence)?next.positionSequence:null;
      const newerTeleport=nextSequence!==null&&(positionSequence===null||nextSequence>positionSequence);
      const staleTeleport=nextSequence!==null&&positionSequence!==null&&nextSequence<positionSequence;
      if((staleTeleport||(positionVersion!==version&&!newerTeleport))&&world?.position){next.position=world.position;next.positionSequence=positionSequence;}
      world=next;
      if(!world.phase||world.phase==='play')syncPosition(world);
      const count=rebuild();lastWorldAt=Date.now();
      if(document.pointerLockElement!==canvas)label.textContent=world.phase==='stopped'?'机器人已停止 · 启动后显示世界':world.phase==='error'||world.phase==='disconnected'?'连接中断 · 等待恢复世界':count?'世界已更新 · '+count+' 方块 · 点击画面控制':'等待服务器发送区块';
      scheduleDraw();
    } catch(error) {
      if(error?.name!=='AbortError'&&epoch===generation)label.textContent=error instanceof Error?error.message:String(error);
    } finally {if(worldAbort===controller)worldAbort=null;}
  }

  function payload(){syncView(world?.position);return{...controls(),yaw:viewReady?viewYaw:0,pitch:viewReady?viewPitch:0,...(positionSequence===null?{}:{positionSequence})};}
  async function sendControl(forceStop=false){
    if((disposed&&!forceStop)||(!forceStop&&!visible()))return;
    if(world?.phase&&world.phase!=='play')return;
    if(controlInFlight){controlPending=true;finalStopPending=finalStopPending||forceStop;return;}
    controlInFlight=true;
    const epoch=generation;
    const input=payload();
    if(forceStop)for(const key of ['forward','back','left','right','jump','sprint','sneak'])input[key]=false;
    try{
      const response=await fetch('/api/bot/control',{method:'POST',credentials:'same-origin',keepalive:forceStop,headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
      const data=await response.json().catch(()=>({}));
      if(epoch!==generation||(!active&&!forceStop)||(world?.phase&&world.phase!=='play'))return;
      if(!response.ok){if(!forceStop)label.textContent=data.error||'控制请求失败 '+response.status;}
      else if(data.position&&!forceStop&&syncPosition(data)){world=world||{};world.position=data.position;world.positionSequence=positionSequence;positionVersion++;scheduleDraw();}
    }catch(error){if(!forceStop&&epoch===generation)label.textContent='控制连接中断：'+(error instanceof Error?error.message:String(error));}
    finally{
      controlInFlight=false;
      if(controlPending){const stop=finalStopPending;controlPending=false;finalStopPending=false;void sendControl(stop);}
    }
  }
  function queueControl(){
    if(controlTimer||!visible())return;
    controlTimer=setTimeout(()=>{controlTimer=null;void sendControl();},35);
  }
  function syncHeartbeat(){
    const enabled=visible()&&moving();
    if(enabled&&!heartbeat)heartbeat=setInterval(()=>void sendControl(),100);
    if(!enabled&&heartbeat){clearInterval(heartbeat);heartbeat=null;}
  }
  function clearKeys(force=false){
    const changed=pressed.size>0||pointerKeys.size>0;
    pressed.clear();pointerKeys.clear();
    if(controlTimer){clearTimeout(controlTimer);controlTimer=null;}
    syncHeartbeat();
    if(changed||force)void sendControl(true);
  }
  function controlsFocused(){
    return visible()&&(document.pointerLockElement===canvas||document.activeElement===canvas);
  }
  function syncFullscreen(){
    const expanded=pageFullscreen||document.fullscreenElement===frame;
    frame.classList.toggle('fullscreen',expanded);
    if(fullScreenButton)fullScreenButton.textContent=expanded?'退出全屏':'全屏';
    scheduleDraw();
  }
  function setPageFullscreen(next){
    if(next===pageFullscreen)return;
    pageFullscreen=next;
    if(next){
      savedBodyOverflow=document.body?.style?.overflow||'';
      if(document.body?.style)document.body.style.overflow='hidden';
      frame.setAttribute('data-page-fullscreen','true');
    }else{
      if(document.body?.style)document.body.style.overflow=savedBodyOverflow;
      frame.removeAttribute?.('data-page-fullscreen');
    }
    syncFullscreen();
  }
  function setActive(next){
    next=Boolean(next);
    if(next===active){if(next){void load();scheduleDraw();}return;}
    active=next;generation++;
    if(!active){setPageFullscreen(false);worldAbort?.abort();clearKeys(true);if(document.pointerLockElement===canvas)document.exitPointerLock?.();viewReady=false;positionSequence=null;}
    else{void load();scheduleDraw();}
  }

  on(fullScreenButton,'click',async()=>{
    if(pageFullscreen){setPageFullscreen(false);return;}
    if(fullscreenPending||!visible())return;
    fullscreenPending=true;
    const epoch=generation,exiting=Boolean(document.fullscreenElement);
    try{
      if(exiting)await document.exitFullscreen();else await frame.requestFullscreen();
      syncFullscreen();
    }catch(error){
      if(epoch!==generation||!visible())return;
      if(!exiting){setPageFullscreen(true);label.textContent='已进入页面全屏 · Esc 退出';}
      else label.textContent='无法退出全屏：'+(error instanceof Error?error.message:String(error));
    }finally{fullscreenPending=false;}
  });
  on(document,'fullscreenchange',syncFullscreen);
  on(canvas,'click',async event=>{
    if(!visible()||event.pointerType==='touch')return;
    canvas.focus({preventScroll:true});
    try{if(!canvas.requestPointerLock)throw Error('浏览器不支持鼠标锁定');await canvas.requestPointerLock();}
    catch(error){label.textContent='鼠标锁定不可用，可继续用 WASD 移动：'+(error instanceof Error?error.message:String(error));}
  });
  on(document,'pointerlockerror',()=>{label.textContent='鼠标锁定未获准，请点击画面重试；也可用触控拖动视角';});
  on(document,'pointerlockchange',()=>{
    const locked=document.pointerLockElement===canvas;
    label.textContent=locked?'已进入游戏 · WASD 移动 · 空格跳跃 · Esc 释放':'点击画面进入游戏';
    frame.classList.toggle('pointer-locked',locked);
    if(!locked)clearKeys(true);
  });
  function look(dx,dy){
    syncView(world?.position);if(!viewReady||!visible())return;
    viewYaw=normalizeYaw(viewYaw+dx*sensitivity);
    viewPitch=Math.max(-89,Math.min(89,viewPitch+dy*sensitivity));
    scheduleDraw();queueControl();
  }
  on(document,'mousemove',event=>{if(document.pointerLockElement===canvas)look(event.movementX,event.movementY);});
  on(document,'keydown',event=>{
    if(event.code==='Escape'&&pageFullscreen){event.preventDefault();setPageFullscreen(false);clearKeys(true);if(document.pointerLockElement===canvas)document.exitPointerLock?.();return;}
    if(!controlsFocused()||!keyMap[event.code])return;
    event.preventDefault();
    if(!pressed.has(event.code)){pressed.add(event.code);syncHeartbeat();queueControl();}
  });
  on(document,'keyup',event=>{
    if(!pressed.has(event.code))return;
    event.preventDefault();pressed.delete(event.code);queueControl();syncHeartbeat();
  });
  on(document,'focusin',()=>{if(!controlsFocused())clearKeys(true);});
  on(frame,'wheel',event=>{
    if(document.pointerLockElement!==canvas&&document.activeElement!==canvas)return;
    event.preventDefault();fov=Math.max(55,Math.min(100,fov+(event.deltaY>0?4:-4)));
    if(fovInput)fovInput.value=String(fov);scheduleDraw();
  },{passive:false});
  on(fovInput,'input',()=>{const value=Number(fovInput.value);if(Number.isFinite(value)){fov=Math.max(55,Math.min(100,value));scheduleDraw();}});
  on(sensitivityInput,'input',()=>{const value=Number(sensitivityInput.value);if(Number.isFinite(value))sensitivity=Math.max(.05,Math.min(.5,value));});
  on($('viewReset'),'click',()=>{fov=70;sensitivity=.16;if(fovInput)fovInput.value='70';if(sensitivityInput)sensitivityInput.value='.16';syncView(world?.position,true);scheduleDraw();});
  let touch=null;
  on(canvas,'pointerdown',event=>{if(event.pointerType!=='touch'||!visible())return;touch={id:event.pointerId,x:event.clientX,y:event.clientY};canvas.setPointerCapture?.(event.pointerId);});
  on(canvas,'pointermove',event=>{if(!touch||touch.id!==event.pointerId)return;look((event.clientX-touch.x)*1.8,(event.clientY-touch.y)*1.8);touch.x=event.clientX;touch.y=event.clientY;});
  on(canvas,'pointerup',()=>{touch=null;});
  on(canvas,'pointercancel',()=>{touch=null;clearKeys();});
  for(const button of document.querySelectorAll?.('[data-world-key]')||[]){
    on(button,'pointerdown',event=>{if(!visible())return;event.preventDefault();const key=button.dataset.worldKey;if(!Object.hasOwn(controls(),key))return;pointerKeys.set(event.pointerId,key);button.setPointerCapture?.(event.pointerId);syncHeartbeat();queueControl();});
    const release=event=>{pointerKeys.delete(event.pointerId);queueControl();syncHeartbeat();};
    on(button,'pointerup',release);on(button,'pointercancel',release);on(button,'lostpointercapture',release);
  }
  on(window,'blur',()=>clearKeys(true));
  on(document,'visibilitychange',()=>{if(document.hidden){worldAbort?.abort();clearKeys(true);}else{syncHeartbeat();void load();scheduleDraw();}});
  on(window,'pagehide',()=>clearKeys(true));
  on(window,'resize',scheduleDraw);
  on(canvas,'webglcontextlost',event=>{event.preventDefault();contextLost=true;clearKeys(true);label.textContent='图形上下文已丢失，等待恢复';});
  on(canvas,'webglcontextrestored',()=>{contextLost=false;scheduleDraw();});
  const resizeObserver=new ResizeObserver(scheduleDraw);resizeObserver.observe(frame);
  const refreshTimer=setInterval(()=>{if(visible()&&Date.now()-lastWorldAt>3000)void load();},3500);
  function dispose(){
    if(disposed)return;setPageFullscreen(false);clearKeys(true);disposed=true;generation++;worldAbort?.abort();
    clearInterval(refreshTimer);if(heartbeat)clearInterval(heartbeat);if(controlTimer)clearTimeout(controlTimer);if(animationFrame)cancelAnimationFrame(animationFrame);
    resizeObserver.disconnect();
    for(const [target,type,listener,options]of listeners)target.removeEventListener(type,listener,options);
    for(const item of meshes.values())item.mesh.geometry.dispose();meshes.clear();
    for(const material of materials)material.dispose();
    renderer.dispose();
  }
  window.mcWorldView={load,draw:scheduleDraw,setActive,dispose,get stats(){return{...stats};}};
  if(active)void load();
})();`;
