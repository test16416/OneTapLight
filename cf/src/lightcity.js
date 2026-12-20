// 点亮城市城市列表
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
function loadCities(){
  fetch("/api/cities").then(function(r){ return r.json(); }).then(function(d){
    renderCityList(d.cities || [], "cities");
  }).catch(function(){ $("cities").innerHTML = '<p class="hint">统计加载失败，刷新试试。</p>'; });
}
loadCities();
// 点亮城市自动读取：打开页面读城市/运营商填好，用户可改；失败手填，不编。
// 接口顺序与软件版一致：ip.sb → ipwho.is → ipapi.co。
function geoFromData(d){
  if(!d) return null;
  var cityCN = {"beijing":"北京", "shanghai":"上海", "guangzhou":"广州", "shenzhen":"深圳", "tianjin":"天津", "chongqing":"重庆", "chengdu":"成都", "hangzhou":"杭州", "wuhan":"武汉", "xi'an":"西安", "xian":"西安", "nanjing":"南京", "zhengzhou":"郑州", "changsha":"长沙", "dongguan":"东莞", "qingdao":"青岛", "shenyang":"沈阳", "ningbo":"宁波", "kunming":"昆明", "dalian":"大连", "xiamen":"厦门", "hefei":"合肥", "foshan":"佛山", "fuzhou":"福州", "harbin":"哈尔滨", "jinan":"济南", "wenzhou":"温州", "changchun":"长春", "shijiazhuang":"石家庄", "nanchang":"南昌", "guiyang":"贵阳", "nanning":"南宁", "taiyuan":"太原", "suzhou":"苏州", "wuxi":"无锡", "zhuhai":"珠海", "zhongshan":"中山", "huizhou":"惠州", "jiangmen":"江门", "shantou":"汕头", "haikou":"海口", "lanzhou":"兰州", "urumqi":"乌鲁木齐", "hohhot":"呼和浩特", "yinchuan":"银川", "xining":"西宁", "lhasa":"拉萨", "taipei":"台北", "hong kong":"香港", "macau":"澳门", "changzhou":"常州", "nantong":"南通", "xuzhou":"徐州", "yangzhou":"扬州", "shaoxing":"绍兴", "jiaxing":"嘉兴", "jinhua":"金华", "quanzhou":"泉州", "yantai":"烟台", "weifang":"潍坊", "luoyang":"洛阳", "baoding":"保定", "tangshan":"唐山", "handan":"邯郸", "mianyang":"绵阳", "leshan":"乐山", "guilin":"桂林", "liuzhou":"柳州", "sanya":"三亚", "zhanjiang":"湛江"};
  var cands = [d.isp, d.connection && d.connection.isp, d.org, d.connection && d.connection.org, d.asn_organization, d.organization];
  var isp = "";
  for(var ci=0; ci<cands.length; ci++){ var cand=String(cands[ci]||"").trim();
    if(!cand || /(street|road|avenue|boulevard|district|no\.?\s*\d|\d+\s*,|jin-rong)/i.test(cand)) continue;
    isp=cand; break; }
  isp = String(isp).replace(/^AS\d+\s+/i, "").trim();
  var low = isp.toLowerCase();
  if(isp.indexOf("电信") > -1 || low.indexOf("chinanet") > -1 || low.indexOf("china telecom") > -1) isp = "电信";
  else if(isp.indexOf("联通") > -1 || low.indexOf("china169") > -1 || low.indexOf("unicom") > -1) isp = "联通";
  else if(isp.indexOf("移动") > -1 || low.indexOf("cmnet") > -1 || low.indexOf("china mobile") > -1) isp = "移动";
  else if(isp.indexOf("教育网") > -1 || low.indexOf("cernet") > -1) isp = "教育网";
  var city = String(d.city || "").trim().replace(/市$/, "");
  if(cityCN[city.toLowerCase()]) city = cityCN[city.toLowerCase()];
  if(!city && !isp) return null;
  return {city: city, isp: isp};
}
// 多接口投票：城市/运营商分别取多数，单源/不一致标不可靠提示核对。
function voteGeo(list){
  function pick(key){
    var count={}, complete={}, order=[];
    list.forEach(function(r){ var v=r[key]; if(!v) return;
      if(!count[v]) order.push(v); count[v]=(count[v]||0)+1;
      if(r.city && r.isp) complete[v]=true; });
    var best="", bestN=0, tie=false;
    order.forEach(function(v){ var n=count[v]*(complete[v]?10:1)+(complete[v]?1:0);
      if(n>bestN){best=v;bestN=n;tie=false;} else if(n===bestN){tie=true;} });
    return {value:best, sure:(count[best]>=2 && !tie)};
  }
  if(!list.length) return null;
  var c=pick("city"), i=pick("isp");
  if(!c.value && !i.value) return null;
  return {city:c.value, isp:i.value, citySure:c.sure, ispSure:i.sure};
}
function geoNoteText(g){
  var city=g.city ? g.city+(g.citySure?"":"（几家说法不一致，请核对）") : "城市没读到，请手填";
  var isp=g.isp ? g.isp+(g.ispSure?"":"（请核对）") : "运营商没读到，请手填";
  return "已自动读取：" + city + " · " + isp + "，不对可直接改。";
}
function loadGeo(){
  var urls = ["https://api.ip.sb/geoip", "https://ipwho.is/", "https://ipapi.co/json/"];
  var results = [], done = 0;
  urls.forEach(function(u){
    fetch(u).then(function(r){ return r.json(); }).then(function(d){
      var g = geoFromData(d); if(g) results.push(g);
    }).catch(function(){}).then(function(){
      if(++done < urls.length) return;
      var g = voteGeo(results);
      if(!g){ $("rGeoNote").textContent = "自动读取失败，可手填。"; return; }
      if(!$("rCity").value && g.city) $("rCity").value = g.city;
      if(!$("rIsp").value && g.isp) $("rIsp").value = g.isp;
      $("rGeoNote").textContent = geoNoteText(g);
    });
  });
}
loadGeo();

// 同意状态 v3：旧版记录一律忽略，首次打开默认勾选（HTML checked），
// 只有主动取消才写 off。只在加载时同步一次，不在 pageshow 重复覆盖。
function syncConsent(){ try{ $("rConsent").checked = localStorage.getItem("lightCityConsentV3") !== "off"; }catch(e){} }
syncConsent();
$("rConsent").onchange = function(){ try{ if($("rConsent").checked) localStorage.removeItem("lightCityConsentV3"); else localStorage.setItem("lightCityConsentV3", "off"); }catch(e){} if(!$("rConsent").checked) $("rMsg").textContent = "已关闭上报，不会再上报，并已记住你的选择。"; };
$("rSubmit").onclick = function(){
  if(!$("rConsent").checked){ $("rMsg").textContent = "上报已关闭，勾选后才能上报。"; return; }
  var body = {
    city: $("rCity").value.trim(),
    isp: $("rIsp").value.trim(),
    platform: $("rPlatform").value,
    ok: $("rOk").value === "1",
    delay: $("rDelay").value === "" ? null : Number($("rDelay").value)
  };
  if(!body.city || !body.isp){ $("rMsg").textContent = "城市和运营商都要填。"; return; }
  fetch("/api/report", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)})
    .then(function(r){ return r.json().then(function(d){ return {status: r.status, d: d}; }); })
    .then(function(x){
      $("rMsg").textContent = x.status === 200 ? "已记录，感谢点亮城市！" : (x.d.error || "上报失败");
      if(x.status === 200) loadCities();
    })
    .catch(function(){ $("rMsg").textContent = "上报失败，检查网络再试。"; });
};
