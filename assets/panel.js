let mode='direct';let lastConnected=false;let busy=false;let msgHoldUntil=0;let reconnectTimer=null;
function setMsg(t,holdMs){document.getElementById('msg').textContent=t;if(holdMs)msgHoldUntil=Date.now()+holdMs;}
function setConnectBtn(t){document.getElementById('connectBtn').textContent=t;}
// 已连接时切换任何连接设置（DNS64 开关/地区、直连/二跳）自动重连生效；
// 未连接时只改设置，不自动连接。短时间内连续切换只重连最后一次。
function scheduleReconnect(){
if(!lastConnected)return;
setMsg('正在重连…');setConnectBtn('重连中…');
clearTimeout(reconnectTimer);
reconnectTimer=setTimeout(()=>connect(true),350);}
function dnsChanged(){const on=document.getElementById('dnsSwitch').checked;
document.getElementById('dnsSel').disabled=!on;
document.getElementById('dnsLabel').textContent=on?'DNS64 已开（X 能打开靠它）':'DNS64 已关（X 打不开时打开）';
scheduleReconnect();}
function setMode(m){const changed=m!==mode;mode=m;
document.getElementById('mDirect').className=m==='direct'?'on':'';
document.getElementById('mChain').className=m==='chain'?'on':'';
document.getElementById('frontBox').style.display=m==='chain'?'block':'none';
if(changed)scheduleReconnect();}

// ---- 私钥打码：文本框只显示打码版，真实配置只存内存变量，截图不露私钥 ----
let realConf='';
const KEY_MASK='••••••••••••••••（私钥已打码）';
function maskConf(conf){return String(conf).replace(/^([ \t]*PrivateKey[ \t]*=[ \t]*).*$/mi,'$1'+KEY_MASK);}
function getConf(){
const shown=document.getElementById('conf').value;
if(shown.indexOf(KEY_MASK)>=0&&realConf){
const m=realConf.match(/^[ \t]*PrivateKey[ \t]*=[ \t]*(.+)$/mi);
if(m)return shown.replace(KEY_MASK,m[1].trim());}
return shown;}
function setConfDisplay(conf){realConf=conf;document.getElementById('conf').value=maskConf(conf);}
let timer;
document.getElementById('conf').addEventListener('input',()=>{
clearTimeout(timer);timer=setTimeout(parseConf,400);});
async function parseConf(){
const conf=getConf().trim();
const badge=document.getElementById('badge');
if(!conf){badge.innerHTML='';return;}
const r=await fetch('/api/parse',{method:'POST',body:JSON.stringify({conf})});
const d=await r.json();
badge.innerHTML=d.ok?'<span class="badge">已识别 '+d.platform+' 节点 · '+d.endpoint+'</span>'
:'<span class="badge err">'+d.error+'</span>';
if(d.ok){setConfDisplay(conf);autoAddProfile(conf);}}
document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('drop',async e=>{e.preventDefault();
const f=e.dataTransfer.files[0];if(!f)return;
setConfDisplay(await f.text());parseConf();});
async function connect(reconnect){
const conf=getConf();
const front=document.getElementById('front').value;
if(reconnect&&mode==='chain'&&!front.trim()){
setMsg('二跳要先粘贴前置节点，粘贴后点「一键连接」（当前连接没断）',6000);
setConnectBtn('已连接（点这里重连）');return;}
busy=true;setMsg(reconnect?'正在重连…':'正在连接…');setConnectBtn(reconnect?'重连中…':'连接中…');
try{
const r=await fetch('/api/connect',{method:'POST',body:JSON.stringify({conf,front,mode,dns:document.getElementById('dnsSel').value,dnsOn:document.getElementById('dnsSwitch').checked,reconnect:!!reconnect})});
const d=await r.json();
if(!d.ok){busy=false;setConnectBtn(lastConnected?'已连接（点这里重连）':'一键连接');
setMsg((reconnect?'重连失败：':'连接失败：')+d.error+'（配置还在，改好再点「一键连接」）',8000);alert(d.error);}
}catch(e){busy=false;setConnectBtn('一键连接');setMsg('连接失败：程序没响应，配置还在，再点「一键连接」重试',8000);}}
async function disconnect(){clearTimeout(reconnectTimer);busy=false;
setMsg('正在断开…');setConnectBtn('一键连接');
await fetch('/api/disconnect',{method:'POST'});lastConnected=false;setMsg('已断开',3000);}
async function exitApp(){await fetch('/api/exit',{method:'POST'});
document.body.innerHTML='<div style="padding:40px;font-family:sans-serif">程序已退出，可以关掉这个页面了。</div>';}
function escHtml(s){return String(s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function renderCityList(list, elId){
  var el=document.getElementById(elId); if(!el) return;
  var byCity={};
  (list||[]).forEach(function(c){ var k=c.city; if(!k) return; byCity[k]=byCity[k]||{city:k,ok:0,fail:0,delaySum:0,delayN:0};
    byCity[k].ok+=c.okCount||0; byCity[k].fail+=c.failCount||0;
    if(c.avgDelay!=null){byCity[k].delaySum+=c.avgDelay*(c.okCount||0);byCity[k].delayN+=(c.okCount||0);} });
  var arr=Object.keys(byCity).map(function(k){return byCity[k];});
  arr.sort(function(a,b){return (b.ok+b.fail)-(a.ok+a.fail);});
  var lit=arr.filter(function(c){return c.ok>0;}).length;
  var total=arr.reduce(function(s,c){return s+c.ok+c.fail;},0);
  var h='<p style="font-weight:700;margin:8px 0">已点亮 '+lit+' 个城市 · 共 '+total+' 条上报</p>';
  if(!arr.length){ el.innerHTML=h+'<p class="hint">还没有上报数据，来点亮第一个城市。</p>'; return; }
  h+='<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:6px;max-height:216px;overflow-y:auto;padding-right:2px">';
  arr.forEach(function(c){ var avg=c.delayN?Math.round(c.delaySum/c.delayN):null; var on=c.ok>0;
    h+='<div style="border:1px solid '+(on?'#86efac':'#e5e7eb')+';background:'+(on?'#f0fdf4':'#fafafa')+';border-radius:8px;padding:6px 8px">'
      +'<div style="display:flex;justify-content:space-between;align-items:center;gap:4px"><b style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+escHtml(c.city)+'</b>'
      +'<span style="font-size:11px;padding:1px 6px;border-radius:999px;color:#fff;flex:none;background:'+(on?'#16a34a':'#9ca3af')+'">'+(on?'已点亮':'未点通')+'</span></div>'
      +'<div style="font-size:12px;color:#475569;margin-top:2px;white-space:nowrap">通 '+c.ok+' / 不通 '+c.fail+(avg!=null?' · '+avg+'ms':'')+'</div></div>'; });
  h+='</div>'; el.innerHTML=h;
}
function renderLocalMap(){try{var rec=JSON.parse(localStorage.getItem('lightCityPending')||'null');
if(rec&&rec.city){var ok=String(rec.state||'').indexOf('已连接')>=0;
renderCityList([{city:rec.city,isp:rec.isp,platform:rec.platform,okCount:ok?1:0,failCount:ok?0:1,avgDelay:parseInt(rec.delay)||null}],'cityList');return;}}catch(e){}
renderCityList([],'cityList');}
renderLocalMap();
async function loadGeo(){
try{const r=await fetch('/api/geo');const d=await r.json();
if(d.ok){
const c=document.getElementById('lcCity'),i=document.getElementById('lcISP');
if(!c.value&&d.city)c.value=d.city;
if(!i.value&&d.isp)i.value=d.isp;
document.getElementById('lcGeoNote').textContent=d.note||('已自动读取：'+(d.city||'')+' · '+(d.isp||'')+'，不对可直接改。');
}else{document.getElementById('lcGeoNote').textContent='自动读取失败，可手填。';}
}catch(e){document.getElementById('lcGeoNote').textContent='自动读取失败，可手填。';}}
loadGeo();
function applyConsent(on){
document.getElementById('lightCity').checked=on;
document.getElementById('lightCityBox').style.display=on?'block':'none';}
function lightCityToggle(){
const on=document.getElementById('lightCity').checked;
document.getElementById('lightCity').dataset.consent=on?'on':'off';
applyConsent(on);
// 同意状态存程序端文件（随机端口下 localStorage 不可靠），主动取消才记住关闭
fetch('/api/consent',{method:'POST',body:JSON.stringify({on})}).catch(()=>{});
if(!on)document.getElementById('lcNote').textContent='已关闭上报，不会再上报，并已记住你的选择。';}
// 同意状态由程序端直接渲染进页面（首次默认勾选），不再异步同步。
// 再按程序端渲染值强制对齐一次，防浏览器表单恢复把勾选改掉
//（v0.1.9 真机截图未勾选的可能原因之一）。只有主动点选才 POST 写记录。
function syncConsentFromServer(){const el=document.getElementById('lightCity');
applyConsent(el.dataset.consent!=='off');}
window.addEventListener('pageshow',syncConsentFromServer);
syncConsentFromServer();
function lightCitySubmit(){
const city=document.getElementById('lcCity').value.trim();
const isp=document.getElementById('lcISP').value.trim();
if(!city||!isp){alert('先填城市和运营商');return;}
// 服务器未部署：只存本机浏览器，不发送任何请求
const rec={city,isp,platform:document.getElementById('sPlat').textContent,
state:document.getElementById('sState').textContent,
delay:document.getElementById('sDelay').textContent,at:new Date().toISOString()};
localStorage.setItem('lightCityPending',JSON.stringify(rec));
document.getElementById('lcNote').textContent=
renderLocalMap();const rb=document.getElementById('reportBtn');rb.textContent='已上报（存在本机）';setTimeout(()=>rb.textContent='上报这一条',3000);document.getElementById('lcNote').textContent='已记在本机：'+city+' · '+isp+' · '+rec.state+' · 延迟 '+rec.delay+'。服务器上线前不会上传。';}
async function poll(){
try{const r=await fetch('/api/status');const d=await r.json();
lastConnected=!!d.connected;
if(Date.now()>=msgHoldUntil)document.getElementById('msg').textContent=d.message;if(d.logPath)document.getElementById('logPath').value=d.logPath;
if(d.connected){busy=false;setConnectBtn('已连接（点这里重连）');}
else if(!busy)setConnectBtn('一键连接');
document.getElementById('sState').textContent=d.connected?('已连接（'+(d.mode==='chain'?'二跳':'直连')+'）'):'未连接';
document.getElementById('sPlat').textContent=d.platform||'-';
document.getElementById('sDelay').textContent=d.latencyMs>0?d.latencyMs+' ms':'-';
document.getElementById('sIP').textContent=d.exitIP||'-';
document.getElementById('sLoc').textContent=d.exitLoc||'-';
}catch(e){}}

// ---- 多个配置文件：列表只显示名称/平台，私钥不进列表 ----
let lastAutoAdd='';
async function autoAddProfile(conf){
if(conf===lastAutoAdd)return;
try{const r=await fetch('/api/profiles',{method:'POST',body:JSON.stringify({conf})});
const d=await r.json();
if(d.ok){lastAutoAdd=conf;renderProfiles(d);
if(d.message){const b=document.getElementById('badge');
b.innerHTML+=' <span class="badge">'+escHtml(d.message)+'</span>';}}
else setMsg('配置没加入列表：'+(d.error||'未知错误')+'，再粘贴一次试试',8000);
}catch(e){setMsg('配置没加入列表：程序没响应，再粘贴一次试试',8000);}}
function renderProfiles(d){
const box=document.getElementById('profileList');
const cb=document.getElementById('clearProfilesBtn');if(cb)cb.style.display=(d.profiles&&d.profiles.length)?'':'none';
if(!d.profiles||!d.profiles.length){box.innerHTML='<span class="note">还没有保存的配置，粘贴一份就会出现在这里。</span>';return;}
box.innerHTML=d.profiles.map(p=>
'<span class="prof'+(p.selected?' on':'')+'" onclick="selectProfile(\''+p.id+'\')" title="'+escHtml(p.endpoint)+'">'
+'<span class="pname">'+escHtml(p.name)+'</span>'
+'<button class="ren" title="改名" onclick="event.stopPropagation();renameProfile(\''+p.id+'\',\''+escHtml(p.name)+'\')">✎</button>'
+'<button class="del" title="删除" onclick="event.stopPropagation();deleteProfile(\''+p.id+'\',\''+escHtml(p.name)+'\')">×</button></span>').join('');}
async function loadProfiles(restore){
try{const r=await fetch('/api/profiles');const d=await r.json();
if(!d.ok)return;renderProfiles(d);
if(restore&&d.selectedId&&!getConf().trim())
await selectProfile(d.selectedId,true);}catch(e){}}
async function selectProfile(id,silent){
try{const r=await fetch('/api/profiles/select',{method:'POST',body:JSON.stringify({id})});
const d=await r.json();if(!d.ok){alert(d.error);return;}
renderProfiles(d);
setConfDisplay(d.conf);lastAutoAdd=d.conf.trim();parseConf();
if(!silent)scheduleReconnect();}catch(e){}}
async function deleteProfile(id,name){
if(!confirm('删除配置「'+name+'」？删了就没了。'))return;
const r=await fetch('/api/profiles/delete',{method:'POST',body:JSON.stringify({id})});
renderProfiles(await r.json());}
async function renameProfile(id,name){
const n=prompt('给这个配置起个名字：',name);if(!n||!n.trim())return;
const r=await fetch('/api/profiles/rename',{method:'POST',body:JSON.stringify({id,name:n.trim()})});
renderProfiles(await r.json());}
async function clearProfiles(){
if(!confirm('清空全部保存的配置？当前连接会断开，删了就没了。'))return;
const r=await fetch('/api/profiles/clear',{method:'POST'});const d=await r.json();
renderProfiles(d);setConfDisplay('');lastAutoAdd='';
document.getElementById('badge').innerHTML='';poll();}
loadProfiles(true);
setInterval(poll,1500);poll();

function agreeTerms(){document.getElementById('termsMask').style.display='none';}
function disagreeTerms(){exitApp();}

async function copyLogPath(){const v=document.getElementById('logPath').value;try{await navigator.clipboard.writeText(v);setMsg('日志路径已复制',3000);}catch(e){const i=document.getElementById('logPath');i.select();document.execCommand('copy');setMsg('日志路径已复制',3000);}}
async function openLog(){await fetch('/api/openlog',{method:'POST'});}
async function openLogDir(){await fetch('/api/openlog?dir=1',{method:'POST'});}
