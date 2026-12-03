export const dashboardScript = String.raw`
const $ = id => document.getElementById(id);
const labels = {play:'已加入服务器',connecting:'正在连接',login:'正在登录',stopped:'已停止',disconnected:'等待重连',error:'连接异常'};
let busy=false, refreshing=null, configDirty=false, configRevision=0, loggingOut=false, epoch=0, revision=0, logs=[], lastState=null;
const pending=new Set();
function notice(id,text,tone='') { $(id).textContent=text; $(id).dataset.tone=tone; }
function invalidateSession() {
  epoch++;revision++;for(const controller of pending)controller.abort();pending.clear();refreshing=null;
}
function showLogin(message='') {
  invalidateSession();window.mcWorldView?.setActive(false);lastState=null;logs=[];loggingOut=false;setBusy(false);
  $('logout').disabled=false;$('loginButton').disabled=false;
  $('app').hidden=true; $('login').hidden=false; notice('loginError',message,'error');
}
function showApp() { $('login').hidden=true; $('app').hidden=false; window.mcWorldView?.setActive(true); }
async function api(path,method='GET',body) {
  const session=epoch, abort=new AbortController(), timer=setTimeout(()=>abort.abort(),15000);
  pending.add(abort);
  try {
    const response=await fetch(path,{method,credentials:'same-origin',signal:abort.signal,headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json().catch(()=>null);
    if(response.status===401&&path!=='/api/login'&&session===epoch)showLogin($('app').hidden?'':'登录已过期，请重新登录');
    if(!response.ok)throw Error(data?.error||'请求失败（'+response.status+'）');
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('服务器返回格式异常，请重试');
    return data;
  } catch(error) { if(error.name==='AbortError')throw Error('请求超时，请检查网络后重试'); throw error; }
  finally { clearTimeout(timer);pending.delete(abort); }
}
function setTarget(target) {
  if(!target)return;
  $('targetLabel').textContent=target.hostname+':'+target.port;
  if(!configDirty&&![$('host'),$('port')].includes(document.activeElement)) { $('host').value=target.hostname; $('port').value=String(target.port); }
}
function formatTime(value) { return value?new Date(value).toLocaleTimeString():'—'; }
function renderLogs() {
  const filter=$('logFilter').value,names={chat:'聊天',sent:'发送',system:'系统',error:'错误',joined:'加入'};
  const shown=logs.filter(entry=>filter==='all'||(filter==='chat'?['chat','sent'].includes(entry.kind):entry.kind===filter));
  const text=shown.slice().reverse().map(entry=>'['+formatTime(entry.at)+'] ['+(names[entry.kind]||entry.kind)+'] '+entry.text).join('\n')||'暂无符合条件的事件';
  if($('logs').textContent!==text)$('logs').textContent=text;
}
function setBusy(value) {
  busy=value;
  for(const id of ['startButton','stop','chatButton','saveConfig','probeButton'])$(id).disabled=value;
  if(!value&&lastState) { $('chatButton').disabled=!lastState.connected; $('stop').disabled=!lastState.desired; }
}
function render(state) {
  lastState=state;const phase=labels[state.phase]||'状态未知';
  $('connectionHeader').textContent=state.connected?'在线运行':phase;
  $('connectionPill').dataset.state=state.phase;
  $('sideStatus').textContent=state.connected?'已连接游戏服务器':phase;
  $('overviewTitle').textContent=state.connected?'你的世界正在运行':phase;
  $('overviewCopy').textContent=state.connected?'附近区块已同步，点击画面进入游戏。':state.disconnectReason||'设置服务器地址和用户名，然后启动机器人。';
  $('phase').textContent=phase;
  $('dot').className='dot '+(state.phase==='play'?'play':state.phase==='error'?'error':'');
  $('connection').textContent=state.connected?'在线':'未连接';$('username').textContent=state.username||'—';
  if(document.activeElement!==$('botname')&&!$('botname').dataset.edited)$('botname').value=state.username||'CodexBot';
  for(const [id,key] of [['keepalives','keepAlives'],['packets','packets'],['chunkCount','chunkCount']])$(id).textContent=String(state[key]??'—');
  $('health').textContent=state.health==null?'—':Math.max(0,state.health).toFixed(0)+'/20';
  $('food').textContent=state.food==null?'—':state.food+'/20';
  $('coords').textContent=state.position?'X '+state.position.x.toFixed(1)+' · Y '+state.position.y.toFixed(1)+' · Z '+state.position.z.toFixed(1):'坐标等待中';
  logs=state.logs||[];renderLogs();setTarget(state.target);if(!busy)setBusy(false);
  $('updated').textContent='已同步 '+new Date().toLocaleTimeString()+' · 每 5 秒刷新';
}
async function refresh() {
  if(refreshing||busy||loggingOut||$('app').hidden||document.hidden)return;
  const requestRevision=revision,session=epoch,task={};refreshing=task;
  try { const state=await api('/api/bot');if(session===epoch&&requestRevision===revision&&!$('app').hidden)render(state); }
  catch(error) { if(!$('app').hidden&&session===epoch)$('updated').textContent='同步中断 · '+error.message; }
  finally { if(refreshing===task)refreshing=null; }
}
async function action(path,body) {
  if(busy||loggingOut||$('app').hidden)return false;
  const session=epoch;revision++;setBusy(true);notice('actionError','');
  if(path!=='/api/bot/chat')window.mcWorldView?.setActive(false);
  try {
    const result=await api(path,'POST',body);if(session!==epoch)return false;
    if(result.phase)render(result);
    else try {const state=await api('/api/bot');if(session===epoch)render(state);} catch(error) {if(session===epoch)$('updated').textContent='操作已完成，状态同步中断 · '+error.message;}
    return true;
  } catch(error) { if(session===epoch)notice('actionError',error.message,'error');return false; }
  finally { if(session===epoch){setBusy(false);if(!$('app').hidden&&!loggingOut)window.mcWorldView?.setActive(true);} }
}
$('loginForm').onsubmit=async event=>{
  event.preventDefault();if($('loginButton').disabled||loggingOut)return;invalidateSession();const session=epoch;$('loginButton').disabled=true;notice('loginError','');
  try { await api('/api/login','POST',{username:$('user').value.trim(),password:$('password').value});if(session!==epoch)return;$('password').value='';const state=await api('/api/bot');if(session!==epoch)return;showApp();render(state); }
  catch(error) { if(session===epoch)notice('loginError',error.message,'error'); }
  finally { if(session===epoch)$('loginButton').disabled=false; }
};
$('configForm').oninput=()=>{configDirty=true;configRevision++;};
$('botname').oninput=()=>{$('botname').dataset.edited='true';};
$('configForm').onsubmit=async event=>{
  event.preventDefault();if(busy||loggingOut||$('app').hidden)return;
  const session=epoch,draft=configRevision;revision++;setBusy(true);window.mcWorldView?.setActive(false);notice('configNotice','保存中…');
  try { const data=await api('/api/config','POST',{hostname:$('host').value.trim(),port:Number($('port').value)});if(session!==epoch)return;configDirty=draft!==configRevision;setTarget(data.target);notice('configNotice',configDirty?'上一份配置已保存；当前修改尚未保存':data.reconnecting?'已保存，正在切换并重连':'配置已保存','success');try{const state=await api('/api/bot');if(session===epoch)render(state);}catch(error){if(session===epoch)$('updated').textContent='配置已保存，状态同步中断 · '+error.message;} }
  catch(error) { if(session===epoch)notice('configNotice',error.message,'error'); }
  finally { if(session===epoch){setBusy(false);if(!$('app').hidden&&!loggingOut)window.mcWorldView?.setActive(true);} }
};
$('probeButton').onclick=async()=>{
  if(busy||loggingOut||$('app').hidden)return;const session=epoch;setBusy(true);notice('configNotice','测试连接中…');
  try { const data=await api('/api/server/probe','POST',{hostname:$('host').value.trim(),port:Number($('port').value)});if(session!==epoch)return;const version=data.status?.version;notice('configNotice',data.ok?'连接成功 · '+data.elapsedMs+' ms'+(version?' · '+version.name:'')+(version&&version.protocol!==47?'（当前机器人仅支持协议 47）':''):'连接失败：'+data.error,data.ok?'success':'error'); }
  catch(error) { if(session===epoch)notice('configNotice',error.message,'error'); }finally {if(session===epoch)setBusy(false);}
};
$('startForm').onsubmit=event=>{event.preventDefault();void action('/api/bot/start',{username:$('botname').value.trim()});};
$('stop').onclick=()=>action('/api/bot/stop');
$('chatForm').onsubmit=async event=>{event.preventDefault();const message=$('message').value.trim();if(new TextEncoder().encode(message).length>100){notice('actionError','聊天消息需要 1–100 字节（中文通常每字 3 字节）','error');return;}if(message&&await action('/api/bot/chat',{message}))if($('message').value.trim()===message)$('message').value='';};
$('logout').onclick=async()=>{
  if(loggingOut)return;invalidateSession();const session=epoch;loggingOut=true;setBusy(true);$('logout').disabled=true;window.mcWorldView?.setActive(false);
  try {await api('/api/logout','POST');if(session===epoch)showLogin();}
  catch(error){if(session===epoch&&!$('app').hidden)notice('actionError','退出失败：'+error.message,'error');}
  finally{if(session===epoch){loggingOut=false;setBusy(false);$('logout').disabled=false;if(!$('app').hidden)window.mcWorldView?.setActive(true);}}
};
$('logFilter').onchange=renderLogs;
$('exportLogs').onclick=()=>{const blob=new Blob([JSON.stringify(logs,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='minecraft-events-'+new Date().toISOString().slice(0,10)+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
setInterval(()=>void refresh(),5000);
const initialEpoch=epoch;
api('/api/bot').then(state=>{if(initialEpoch!==epoch)return;showApp();render(state);}).catch(error=>{if(initialEpoch===epoch)notice('loginError',error.message,'error');});
`;
