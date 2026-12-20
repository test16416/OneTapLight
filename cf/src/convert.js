var DNS64_OPTIONS = {
  auto: ["2602:fc59:b0:9e::64", "2001:67c:2960::64"],
  ztvi: ["2602:fc59:b0:9e::64"],
  level66: ["2001:67c:2960::64"],
  level66b: ["2001:67c:2960::6464"],
  trex: ["2001:67c:2b0::4"],
  nat64nl: ["2a00:1098:2b::1"],
  nat64uk: ["2a00:1098:2c::1"],
  nat64hel: ["2a01:4f9:c010:3f02::1"],
  nat64ash: ["2a01:4ff:f0:9876::1"],
  go6lab: ["2001:67c:27e4::64"]
};
function currentDNS64(orig){ var sw = document.getElementById("dnsSwitch");
  if(sw && !sw.checked) return (orig && orig.length) ? orig : ["1.1.1.1"];
  var sel = document.getElementById("dnsSel"); return DNS64_OPTIONS[sel ? sel.value : "auto"] || DNS64_OPTIONS.auto; }
function $(id){return document.getElementById(id)}

// 平台与地区识别：Route64 端点常是纯 IP，靠注释/地址段(2a11:6c7::/32)识别；
// 地区从端点域名与配置注释提取，城市码优先于国家码。
var CITY_CODES = {tpe:"台北",sin:"新加坡",tyo:"东京",hkg:"香港",fra:"法兰克福",ams:"阿姆斯特丹",lon:"伦敦",hel:"赫尔辛基",arn:"斯德哥尔摩",osl:"奥斯陆",par:"巴黎",syd:"悉尼",yyz:"多伦多",zrh:"苏黎世",lis:"里斯本",mxp:"米兰",jnb:"约翰内斯堡",akl:"奥克兰",los:"拉各斯"};
var COUNTRY_CODES = {tw:"台湾",sg:"新加坡",jp:"日本",hk:"香港",us:"美国",de:"德国",nl:"荷兰",uk:"英国",gb:"英国",fi:"芬兰",se:"瑞典",no:"挪威",fr:"法国",au:"澳大利亚",ca:"加拿大",ch:"瑞士",pt:"葡萄牙",it:"意大利",za:"南非",nz:"新西兰",ng:"尼日利亚"};
var REGION_NAMES = {singapore:"新加坡",tokyo:"东京",taipei:"台北","hong kong":"香港",frankfurt:"法兰克福",amsterdam:"阿姆斯特丹",london:"伦敦",helsinki:"赫尔辛基",stockholm:"斯德哥尔摩",oslo:"奥斯陆",paris:"巴黎",sydney:"悉尼","新加坡":"新加坡","东京":"东京","台北":"台北","台湾":"台湾","香港":"香港","日本":"日本","德国":"德国","荷兰":"荷兰","英国":"英国","芬兰":"芬兰","瑞典":"瑞典","挪威":"挪威","法国":"法国","美国":"美国"};
function extractRegion(host, text){
  var comments = text.split(/\r?\n/).filter(function(l){ var t=l.trim(); return t.indexOf("#")===0 || t.indexOf(";")===0; });
  var texts = [host].concat(comments);
  var tables = [CITY_CODES, COUNTRY_CODES];
  for(var ti=0; ti<tables.length; ti++){
    for(var i=0; i<texts.length; i++){
      var tokens = texts[i].toLowerCase().split(/[^a-z0-9]+/);
      for(var j=0; j<tokens.length; j++){
        var tok = tokens[j].replace(/^[0-9]+|[0-9]+$/g, "");
        if(tables[ti][tok]) return tables[ti][tok];
      }
    }
  }
  var joined = texts.join(" ").toLowerCase();
  for(var kw in REGION_NAMES){ if(joined.indexOf(kw) > -1) return REGION_NAMES[kw]; }
  return "";
}
function detectPlatformRegion(text, host, address){
  var h = (host || "").toLowerCase(), platform = "WireGuard";
  if(h.indexOf("getip.online") > -1) platform = "GetIP";
  else if(h.indexOf("route64") > -1 || text.toLowerCase().indexOf("route64") > -1) platform = "Route64";
  else if((address || "").toLowerCase().split(",").some(function(a){ return a.trim().indexOf("2a11:6c7:") === 0; })) platform = "Route64";
  return {platform: platform, region: extractRegion(host, text)};
}
function parseConf(text){
  var lines = text.split(/\\r?\\n/).filter(function(l){
    var t = l.trim().toLowerCase();
    return !(t.indexOf("ping") === 0 || t.indexOf("ping=") > -1 || t.indexOf("ping6") > -1);
  });
  var f = {};
  lines.forEach(function(l){
    var m = l.match(/^\\s*([A-Za-z]+)\\s*=\\s*(.+?)\\s*$/);
    if(m) f[m[1].toLowerCase()] = m[2];
  });
  var missing = [];
  if(!f.privatekey) missing.push("PrivateKey");
  if(!f.address) missing.push("Address");
  if(!f.publickey) missing.push("PublicKey");
  if(!f.endpoint) missing.push("Endpoint");
  if(missing.length) return {missing: missing};
  var ep = f.endpoint, host, port;
  var m6 = ep.match(/^\\[(.+)\\]:(\\d+)$/);
  if(m6){ host = m6[1]; port = m6[2]; }
  else { var i = ep.lastIndexOf(":"); host = ep.slice(0, i); port = ep.slice(i + 1); }
  if(!host || !/^\\d+$/.test(port)) return {missing: ["Endpoint 端口"]};
  var addr = f.address.split(",")[0].trim().split("/")[0];
  var det = detectPlatformRegion(text, host, f.address);
  return {privateKey: f.privatekey, publicKey: f.publickey, presharedKey: f.presharedkey || "",
    host: host, port: port, addr: addr, platform: det.platform, region: det.region, dns: f.dns ? f.dns.split(',').map(function(x){return x.trim();}).filter(Boolean) : []};
}
function frontBlock(text){
  var t = (text || "").trim();
  if(!t) return null;
  var lines = t.split(/\\r?\\n/);
  var start = -1;
  for(var i = 0; i < lines.length; i++){ if(/^\\s*-\\s/.test(lines[i])){ start = i; break; } }
  if(start < 0) return null;
  var block = [lines[start]];
  for(var j = start + 1; j < lines.length; j++){
    if(/^\\s*-\\s/.test(lines[j]) && lines[j].search(/\\S/) <= lines[start].search(/\\S/)) break;
    block.push(lines[j]);
  }
  var base = block[0].search(/\\S/);
  var out = block.map(function(l){ return "  " + l.slice(base); });
  out[0] = out[0].replace(/name:\\s*("[^"]*"|'[^']*'|[^,}]+)/, 'name: "前置节点"');
  if(out[0].indexOf("name:") < 0) out[0] = out[0].replace(/-\\s*\\{/, '- {name: "前置节点", ');
  var joined = out.join("\\n");
  if(!/udp:\\s*true/.test(joined)){
    if(/\\}\\s*$/.test(out[0]) && out.length === 1) out[0] = out[0].replace(/\\}\\s*$/, ", udp: true}");
    else out.push("    udp: true");
  }
  return out.join("\\n");
}
function buildYaml(c, chain, frontText){
  var name = chain ? "二跳出口" : "直连出口";
  var isV6 = c.addr.indexOf(":") > -1;
  var L = [];
  L.push("mixed-port: 7890");
  L.push("allow-lan: false");
  L.push("mode: global");
  L.push("ipv6: true");
  L.push("log-level: info");
  L.push("dns:");
  L.push("  enable: true");
  L.push("  ipv6: true");
  L.push("  enhanced-mode: redir-host");
  L.push("  nameserver:");
  currentDNS64(c.dns).forEach(function(d){ L.push("    - '" + d + "'"); });
  L.push("proxies:");
  if(chain){
    var fb = frontBlock(frontText);
    if(fb) L.push(fb);
    else {
      L.push('  - name: "前置节点"');
      L.push("    type: socks5");
      L.push("    server: 127.0.0.1");
      L.push("    port: 10808");
      L.push("    udp: true");
    }
  }
  L.push('  - name: "' + name + '"');
  L.push("    type: wireguard");
  L.push("    server: " + c.host);
  L.push("    port: " + c.port);
  L.push("    private-key: " + c.privateKey);
  L.push("    public-key: " + c.publicKey);
  if(c.presharedKey) L.push("    preshared-key: " + c.presharedKey);
  L.push("    " + (isV6 ? "ipv6" : "ip") + ": " + c.addr);
  L.push("    allowed-ips: ['::/0']");
  L.push("    udp: true");
  L.push("    mtu: 1280");
  L.push("    remote-dns-resolve: true");
  L.push("    dns: ['" + currentDNS64(c.dns).join("', '") + "']");
  if(chain) L.push('    dialer-proxy: "前置节点"');
  L.push("proxy-groups:");
  L.push('  - name: "节点选择"');
  L.push("    type: select");
  L.push('    proxies: ["' + name + '", DIRECT]');
  L.push("rules:");
  L.push('  - MATCH,节点选择');
  return L.join("\\n") + "\\n";
}
var timer = null;
function generate(){
  var text = $("conf").value.trim();
  $("confErr").textContent = "";
  if(!text){ $("platform").innerHTML = ""; return; }
  var c = parseConf(text);
  if(c.missing){
    $("platform").innerHTML = "";
    $("confErr").textContent = "配置还不完整，缺：" + c.missing.join("、") + "。请粘贴 .conf 全文。";
    return;
  }
  $("platform").innerHTML = '<span class="badge">已识别 ' + c.platform + ' 节点</span>';
  autoAddProfile(text, c);
  $("outDirect").value = buildYaml(c, false, "");
  $("outChain").value = buildYaml(c, true, $("front").value);
  if(!$("front").value.trim())
    $("confErr").textContent = "提醒：二跳版前置是占位地址 127.0.0.1:10808，粘贴你的前置节点后会自动换掉。";
}
function schedule(){ clearTimeout(timer); timer = setTimeout(generate, 300); }
$("conf").addEventListener("input", schedule);
$("front").addEventListener("input", schedule);
$("dnsSel").addEventListener("change", generate);
$("dnsSwitch").addEventListener("change", function(){ var on = $("dnsSwitch").checked;
  $("dnsSel").disabled = !on;
  $("dnsLabel").textContent = on ? "DNS64 已开（X 能打开靠它）" : "DNS64 已关（X 打不开时打开）";
  generate(); });
document.addEventListener("dragover", function(e){ e.preventDefault(); });
document.addEventListener("drop", function(e){
  e.preventDefault();
  var file = e.dataTransfer.files && e.dataTransfer.files[0];
  if(!file) return;
  file.text().then(function(t){ $("conf").value = t; generate(); });
});
function copyOut(id){
  var el = $(id);
  if(!el.value){ $("copyMsg").textContent = "先粘贴配置生成内容。"; return; }
  function done(){ $("copyMsg").textContent = "复制好了，粘到记事本另存为 yaml 文件。"; }
  if(navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard.writeText(el.value).then(done, function(){ el.select(); document.execCommand("copy"); done(); });
  else { el.select(); document.execCommand("copy"); done(); }
}
function downloadOut(id, name){
  var el = $(id);
  if(!el.value){ $("copyMsg").textContent = "先粘贴配置生成内容。"; return; }
  var a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([el.value], {type: "text/yaml"}));
  a.download = name;
  a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); }, 2000);
}
$("copyDirect").onclick = function(){ copyOut("outDirect"); };
$("copyChain").onclick = function(){ copyOut("outChain"); };
$("dlDirect").onclick = function(){ downloadOut("outDirect", "1-直连测试.yaml"); };
$("dlChain").onclick = function(){ downloadOut("outChain", "2-二跳链式测试.yaml"); };


// ---- 多个配置文件：只存本机浏览器 localStorage，不上传；列表不显示私钥 ----
var PROF_KEY = "onetapProfiles";
function profHash(t){ var h = 0; for(var i = 0; i < t.length; i++){ h = ((h << 5) - h + t.charCodeAt(i)) | 0; } return "p" + (h >>> 0).toString(16); }
function loadProfStore(){ try{ var st = JSON.parse(localStorage.getItem(PROF_KEY)) || {list:[],selectedId:""}; if(fixLegacyNames(st)) saveProfStore(st); return st; }catch(e){ return {list:[],selectedId:""}; } }
// 旧版通用名「WireGuard · …」按新识别逻辑重算，如 Route64 · 新加坡 / Route64 · 1
function fixLegacyNames(st){
  var changed = false;
  (st.list || []).forEach(function(p){
    if(!p.name || p.name.indexOf("WireGuard") !== 0) return;
    var c; try{ c = parseConf(p.conf); }catch(e){ return; }
    if(!c || !c.platform || c.platform === "WireGuard") return;
    p.platform = c.platform;
    p.endpoint = (c.host || "") + (c.port ? ":" + c.port : "");
    function taken(name){ return st.list.some(function(x){ return x.id !== p.id && x.name === name; }); }
    if(c.region){
      var name = c.platform + " · " + c.region, base = name, n = 2;
      while(taken(name)){ name = base + " " + n; n++; }
      p.name = name;
    } else {
      var m = 1;
      while(taken(c.platform + " · " + m)) m++;
      p.name = c.platform + " · " + m;
    }
    changed = true;
  });
  return changed;
}
function saveProfStore(st){ try{ localStorage.setItem(PROF_KEY, JSON.stringify(st)); }catch(e){} }
function escP(s){ return String(s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
var lastAutoAdd = "";
function autoAddProfile(text, c){
  var conf = text.trim(); if(!conf || conf === lastAutoAdd) return; lastAutoAdd = conf;
  var st = loadProfStore(), id = profHash(conf);
  var found = null;
  st.list.forEach(function(p){ if(p.id === id) found = p; });
  if(!found){
    var name;
    if(c.region){
      name = c.platform + " · " + c.region;
      var base = name, n = 2;
      while(st.list.some(function(p){ return p.name === name; })){ name = base + " " + n; n++; }
    } else {
      // 没地区：平台名+序号，如 Route64 · 1
      var m = 1;
      name = c.platform + " · " + m;
      while(st.list.some(function(p){ return p.name === name; })){ m++; name = c.platform + " · " + m; }
    }
    st.list.push({id:id, name:name, platform:c.platform, endpoint:(c.host || "") + (c.port ? ":" + c.port : ""), conf:conf});
  }
  st.selectedId = id; saveProfStore(st); renderProfiles(st);
}
function renderProfiles(st){
  st = st || loadProfStore();
  var box = $("profileList"); if(!box) return;
  var cb = $("clearProfilesBtn"); if(cb) cb.style.display = st.list.length ? "" : "none";
  if(!st.list.length){ box.innerHTML = '<span class="hint">还没有保存的配置，粘贴一份就会出现在这里。</span>'; return; }
  box.innerHTML = st.list.map(function(p){
    return '<span class="prof' + (p.id === st.selectedId ? ' on' : '') + '" data-id="' + p.id + '" title="' + escP(p.endpoint) + '">'
      + '<span class="pname">' + escP(p.name) + '</span>'
      + '<button class="ren" data-ren="' + p.id + '" title="改名">✎</button>'
      + '<button class="del" data-del="' + p.id + '" title="删除">×</button></span>';
  }).join("");
  box.querySelectorAll(".prof").forEach(function(el){
    el.addEventListener("click", function(e){
      if(e.target.dataset.del || e.target.dataset.ren) return;
      selectProfile(el.dataset.id);
    });
  });
  box.querySelectorAll("[data-del]").forEach(function(el){
    el.addEventListener("click", function(){
      var st2 = loadProfStore();
      var p = st2.list.filter(function(x){ return x.id === el.dataset.del; })[0];
      if(!confirm("删除配置「" + (p ? p.name : "") + "」？删了就没了。")) return;
      st2.list = st2.list.filter(function(x){ return x.id !== el.dataset.del; });
      if(st2.selectedId === el.dataset.del)
        st2.selectedId = st2.list.length ? st2.list[st2.list.length - 1].id : "";
      saveProfStore(st2); renderProfiles(st2);
    });
  });
  box.querySelectorAll("[data-ren]").forEach(function(el){
    el.addEventListener("click", function(){
      var st2 = loadProfStore();
      var p = st2.list.filter(function(x){ return x.id === el.dataset.ren; })[0];
      if(!p) return;
      var n = prompt("给这个配置起个名字：", p.name);
      if(!n || !n.trim()) return;
      p.name = n.trim().slice(0, 40);
      saveProfStore(st2); renderProfiles(st2);
    });
  });
}
function selectProfile(id){
  var st = loadProfStore();
  var p = st.list.filter(function(x){ return x.id === id; })[0];
  if(!p) return;
  st.selectedId = id; saveProfStore(st); renderProfiles(st);
  $("conf").value = p.conf; lastAutoAdd = p.conf.trim(); generate();
}
var clearBtn = $("clearProfilesBtn");
if(clearBtn) clearBtn.onclick = function(){
  if(!confirm("清空全部保存的配置？删了就没了。")) return;
  try{ localStorage.removeItem(PROF_KEY); }catch(e){}
  lastAutoAdd = ""; $("conf").value = ""; renderProfiles({list:[],selectedId:""});
};
(function restoreProfiles(){
  var st = loadProfStore(); renderProfiles(st);
  if(st.selectedId && !$("conf").value.trim()) selectProfile(st.selectedId);
})();

function agreeTerms(){document.getElementById('termsMask').style.display='none';}
function disagreeTerms(){document.body.innerHTML='<div style="padding:40px;font-family:sans-serif">你已不同意使用条款，页面已关闭，可以关掉这个标签页了。</div>';try{window.close();}catch(e){}}
