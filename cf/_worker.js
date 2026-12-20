// 点亮城市 + 免费节点一键转换（Cloudflare Worker 单文件版）
// 手动部署：把本文件全文复制到 Worker 编辑器粘贴部署。
// 需要绑定一个 KV 命名空间，变量名必须是 CITY_KV（见手动部署说明）。
// 转换工具纯前端运行：私钥只在访客浏览器里处理，不上传、不保存。
// 点亮城市上报只收 {city, isp, platform, ok, delay}，不收 IP 明文、不收私钥。

const PLATFORMS = ["GetIP", "Route64", "Proton", "UnioHost", "6Project", "tahio", "其他"];
const AGG_KEY = "cities:all";
const RATE_LIMIT_PER_HOUR = 20;
const FLUSH_BATCH = 10; // KV 写入节流：攒满 10 条合并写一次，避免超免费额度
const FLUSH_DELAY_MS = 30000;

// 限流与待写聚合先放内存（单个 isolate 内有效，尽力而为；不落库 IP 明文）
const rateMap = new Map(); // hash -> {hour, count}
let pending = new Map(); // aggKey -> record delta
let pendingCount = 0;
let flushTimer = null;

async function hashText(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function cleanField(v, max) {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/[<>"'&\\]/g, "").slice(0, max);
  return s.length ? s : null;
}

function validateReport(body) {
  if (!body || typeof body !== "object") return { error: "请求格式不对" };
  const city = cleanField(body.city, 30);
  const isp = cleanField(body.isp, 30);
  if (!city) return { error: "城市不能为空" };
  if (!isp) return { error: "运营商不能为空" };
  if (!PLATFORMS.includes(body.platform)) return { error: "平台不在名单里" };
  if (typeof body.ok !== "boolean") return { error: "通/不通必须是 true 或 false" };
  let delay = null;
  if (body.delay !== undefined && body.delay !== null && body.delay !== "") {
    delay = Number(body.delay);
    if (!Number.isInteger(delay) || delay < 0 || delay > 10000) return { error: "延迟必须是 0-10000 的整数毫秒" };
  }
  return { value: { city, isp, platform: body.platform, ok: body.ok, delay } };
}

async function checkRate(ip) {
  const hour = Math.floor(Date.now() / 3600000);
  const key = await hashText(ip + ":" + hour);
  const rec = rateMap.get(key);
  if (rec && rec.hour === hour) {
    if (rec.count >= RATE_LIMIT_PER_HOUR) return false;
    rec.count++;
  } else {
    if (rateMap.size > 5000) rateMap.clear();
    rateMap.set(key, { hour, count: 1 });
  }
  return true;
}

function aggKeyOf(r) {
  return r.city + "|" + r.isp + "|" + r.platform;
}

function mergeInto(map, r) {
  const k = aggKeyOf(r);
  const cur = map.get(k) || {
    city: r.city, isp: r.isp, platform: r.platform,
    okCount: 0, failCount: 0, delaySum: 0, delayCount: 0, lastAt: 0,
  };
  if (r.ok) cur.okCount++; else cur.failCount++;
  if (r.delay !== null && r.delay !== undefined) { cur.delaySum += r.delay; cur.delayCount++; }
  cur.lastAt = Date.now();
  map.set(k, cur);
}

async function readAgg(env) {
  const map = new Map();
  if (env && env.CITY_KV) {
    const raw = await env.CITY_KV.get(AGG_KEY);
    if (raw) {
      try {
        for (const rec of JSON.parse(raw)) map.set(aggKeyOf(rec), rec);
      } catch (e) { /* 数据损坏时按空处理，不让页面崩 */ }
    }
  }
  return map;
}

async function flushPending(env) {
  if (!pendingCount || !env || !env.CITY_KV) return;
  const delta = pending;
  pending = new Map();
  pendingCount = 0;
  const all = await readAgg(env);
  for (const rec of delta.values()) {
    const k = aggKeyOf(rec);
    const cur = all.get(k);
    if (!cur) { all.set(k, rec); continue; }
    cur.okCount += rec.okCount;
    cur.failCount += rec.failCount;
    cur.delaySum += rec.delaySum;
    cur.delayCount += rec.delayCount;
    cur.lastAt = Math.max(cur.lastAt || 0, rec.lastAt || 0);
  }
  await env.CITY_KV.put(AGG_KEY, JSON.stringify([...all.values()]));
}

function scheduleFlush(env, ctx) {
  if (pendingCount >= FLUSH_BATCH) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const p = flushPending(env);
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    return p;
  }
  if (!flushTimer) {
    const p = new Promise((resolve) => {
      flushTimer = setTimeout(() => { flushTimer = null; flushPending(env).then(resolve, resolve); }, FLUSH_DELAY_MS);
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  }
  return Promise.resolve();
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function handleReport(request, env, ctx) {
  if (!env || !env.CITY_KV) return json({ error: "服务器还没绑定 KV，暂时不能上报" }, 503);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "请求不是 JSON" }, 400); }
  const v = validateReport(body);
  if (v.error) return json({ error: v.error }, 400);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (!(await checkRate(ip))) return json({ error: "上报太频繁了，一小时后再试" }, 429);
  mergeInto(pending, v.value);
  pendingCount++;
  await scheduleFlush(env, ctx);
  return json({ ok: true, message: "已记录，感谢点亮城市" });
}

async function handleCities(env) {
  const all = await readAgg(env);
  for (const rec of pending.values()) {
    const k = aggKeyOf(rec);
    const cur = all.get(k);
    if (!cur) { all.set(k, { ...rec }); continue; }
    cur.okCount += rec.okCount;
    cur.failCount += rec.failCount;
    cur.delaySum += rec.delaySum;
    cur.delayCount += rec.delayCount;
  }
  const cities = [...all.values()]
    .map((r) => ({
      city: r.city, isp: r.isp, platform: r.platform,
      okCount: r.okCount, failCount: r.failCount,
      avgDelay: r.delayCount ? Math.round(r.delaySum / r.delayCount) : null,
    }))
    .sort((a, b) => (b.okCount + b.failCount) - (a.okCount + a.failCount));
  return json({ cities, kvBound: !!(env && env.CITY_KV) });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/report") {
      if (request.method !== "POST") return json({ error: "只支持 POST" }, 405);
      return handleReport(request, env, ctx);
    }
    if (url.pathname === "/api/cities") {
      if (request.method !== "GET") return json({ error: "只支持 GET" }, 405);
      return handleCities(env);
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "接口不存在" }, 404);
    return new Response(PAGE, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" },
    });
  },
};

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>免费节点一键转换 · 点亮城市</title>
<style>*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#eef4fb;color:#17324f}
.wrap{max-width:1080px;margin:0 auto;padding:16px}
.warn{background:#fff3cd;border:1px solid #f0d48a;border-radius:12px;padding:12px 16px;font-weight:600}
h1{font-size:30px;margin:18px 0 6px}
.sub{color:#4a6a8a;margin:0 0 16px}
.card{background:#fff;border-radius:16px;padding:18px;margin:14px 0;box-shadow:0 2px 10px rgba(23,50,79,.08)}
textarea{width:100%;min-height:110px;border:1px solid #c8d8ea;border-radius:10px;padding:10px;font-family:ui-monospace,Consolas,monospace;font-size:13px}
textarea.out{min-height:150px;background:#f7fbff}
label{font-weight:700;display:block;margin:12px 0 6px}
/* 按钮要有按钮的样子：立体边框+阴影，悬停变色，按下凹陷 */
button{background:linear-gradient(180deg,#3d92ff,#0f66e0);color:#fff;border:1px solid #0b4fae;border-radius:12px;padding:10px 20px;font-size:15px;font-weight:600;cursor:pointer;margin:6px 6px 0 0;
box-shadow:0 3px 0 #0b4fae,0 5px 10px rgba(15,102,224,.3);transition:transform .06s,box-shadow .06s,filter .15s}
button:hover{filter:brightness(1.08)}
button:active{transform:translateY(3px);box-shadow:0 0 0 #0b4fae,inset 0 3px 8px rgba(0,40,100,.45)}
button:disabled{opacity:.45;cursor:not-allowed;transform:none;box-shadow:none}
button.ghost{background:linear-gradient(180deg,#ffffff,#e8f1fc);color:#1a5fb4;border-color:#9dbfdd;box-shadow:0 3px 0 #9dbfdd,0 5px 10px rgba(22,60,110,.12)}
button.ghost:hover{background:linear-gradient(180deg,#ffffff,#dbeafe)}
button.ghost:active{box-shadow:0 0 0 #9dbfdd,inset 0 2px 6px rgba(22,60,110,.25)}
.badge{display:inline-block;background:#e6f4ea;color:#137333;border-radius:999px;padding:3px 12px;font-weight:700;margin:8px 0}
.badge.orange{background:#fef3e2;color:#b25e09}
.badge.grey{background:#eef1f4;color:#5f6b7a}
.hint{color:#4a6a8a;font-size:14px}
.err{color:#c5221f;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
.grid .card{margin:0}
.card h3{margin:4px 0 8px;font-size:19px}
.card p{margin:5px 0;font-size:14px;line-height:1.55}
.card a.btn{display:inline-block;margin-top:10px;background:linear-gradient(180deg,#3d92ff,#0f66e0);border:1px solid #0b4fae;color:#fff;text-decoration:none;border-radius:12px;padding:9px 18px;font-weight:600;
box-shadow:0 3px 0 #0b4fae,0 5px 10px rgba(15,102,224,.3);transition:transform .06s,box-shadow .06s,filter .15s}
.card a.btn:hover{filter:brightness(1.08)}
.card a.btn:active{transform:translateY(3px);box-shadow:0 0 0 #0b4fae,inset 0 3px 8px rgba(0,40,100,.45)}
.bar{height:10px;background:#f3c6c6;border-radius:99px;overflow:hidden;margin:6px 0}
.bar i{display:block;height:100%;background:#34a853}
.cityrow{border-bottom:1px solid #e3edf7;padding:10px 0}
input,select{border:1px solid #9dbfdd;border-radius:12px;padding:9px 12px;font-size:15px;margin:4px 6px 4px 0}
select{cursor:pointer;background:linear-gradient(180deg,#ffffff,#e8f1fc);color:#17324f;box-shadow:0 3px 0 #9dbfdd,0 5px 10px rgba(22,60,110,.12)}
select:hover{filter:brightness(1.03)}
select:active{transform:translateY(2px);box-shadow:0 1px 0 #9dbfdd}
.switch{position:relative;display:inline-block;width:56px;height:30px;vertical-align:middle}
.switch input{opacity:0;width:0;height:0}
.slider{position:absolute;inset:0;background:linear-gradient(180deg,#b9cfe6,#9dbfdd);border:1px solid #84a9cf;border-radius:999px;transition:.2s;cursor:pointer;box-shadow:inset 0 2px 5px rgba(22,60,110,.3)}
.slider:before{content:"";position:absolute;width:24px;height:24px;left:2px;top:2px;background:linear-gradient(180deg,#ffffff,#e8f1fc);border:1px solid #9dbfdd;border-radius:50%;transition:.2s;box-shadow:0 2px 4px rgba(0,0,0,.3)}
.switch:hover .slider{filter:brightness(1.05)}
.switch input:checked + .slider{background:linear-gradient(180deg,#3d92ff,#0f66e0);border-color:#0b4fae}
.switch input:checked + .slider:before{transform:translateX(26px)}
select:disabled{opacity:.45;cursor:not-allowed;box-shadow:none;transform:none}
.consent{background:#f7fbff;border:1px dashed #9dbfdd;border-radius:10px;padding:10px;margin-top:10px}

.profiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;margin-top:10px;max-height:132px;overflow-y:auto;padding:2px}
.profiles .note,.profiles .hint{grid-column:1/-1}
.prof{display:flex;align-items:center;gap:4px;border:1px solid #9dbfdd;border-radius:10px;padding:6px 8px;cursor:pointer;min-width:0;
background:linear-gradient(180deg,#ffffff,#eef4fb);box-shadow:0 2px 0 #9dbfdd,0 3px 6px rgba(22,60,110,.10);
transition:transform .06s,box-shadow .06s,filter .15s;font-size:13px}
.prof .pname{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.prof:hover{filter:brightness(1.04)}
.prof:active{transform:translateY(2px);box-shadow:0 0 0 #9dbfdd,inset 0 2px 6px rgba(22,60,110,.25)}
.prof.on{background:linear-gradient(180deg,#3d92ff,#0f66e0);border-color:#0b4fae;color:#fff;font-weight:700;box-shadow:0 2px 0 #0b4fae,0 3px 8px rgba(15,102,224,.3)}
.prof .del{border:0;background:transparent;box-shadow:none;padding:0 2px;font-size:14px;color:inherit;cursor:pointer;opacity:.65;flex:none}
.prof .del:hover{opacity:1;color:#b3261e}
.prof.on .del:hover{color:#ffd0d0}
.prof .ren{border:0;background:transparent;box-shadow:none;padding:0 2px;font-size:12px;color:inherit;cursor:pointer;opacity:.65;flex:none}
.prof .ren:hover{opacity:1}

.badge.rank{background:#fff3d6;color:#9a6200;border:1px solid #f0d48a}

/* 使用条款同意窗：每次打开都弹，不记住跳过 */
.terms-mask{position:fixed;inset:0;background:rgba(10,35,60,.55);display:flex;align-items:center;justify-content:center;z-index:999;padding:16px}
.terms-box{background:#fff;border:1px solid #d7e7f5;border-radius:16px;max-width:520px;width:100%;padding:22px;box-shadow:0 18px 50px rgba(10,40,80,.35)}
.terms-box h2{margin:0 0 12px;font-size:20px}
.terms-box p{margin:0 0 10px;line-height:1.7;font-size:15px}
.terms-btns{display:flex;gap:12px;margin-top:18px;flex-wrap:wrap}
.terms-btns button{flex:1}</style>
</head>
<body>
<div class="terms-mask" id="termsMask"><div class="terms-box">
<h2>使用条款</h2>
<p>本软件仅供学习交流使用，请在下载后 <b>24 小时内删除</b>。</p>
<p>不得用于违法用途，使用后果自负。</p>
<p>直连看运营商和地区，端点随时可能被封，当备用别当主力。</p>
<div class="terms-btns"><button class="primary" onclick="agreeTerms()">同意并继续</button><button class="danger" onclick="disagreeTerms()">不同意退出</button></div>
</div></div>

<div class="wrap">
<div class="warn">⚠️ 先说清：直连看运营商和地区，我能通不代表你能通，端点随时可能被封。当备用别当主力。</div>
<h1>免费节点一键转换</h1>
<p class="sub">三步：粘贴配置 → 自动生成 → 复制保存。纯前端处理，私钥不上传；配置列表只存在你本机浏览器里，可随时删除。</p>

<div class="card">
<label>第 1 步：粘贴 .conf 配置全文（或把 .conf 文件拖进页面）</label>
<textarea id="conf" placeholder="把 GetIP / Route64 下载的 .conf 全文粘贴到这里"></textarea>
<div id="platform"></div>
<div id="confErr" class="err"></div>
<div id="profileList" class="profiles"></div>
<div style="margin-top:8px"><button id="clearProfilesBtn" style="display:none;color:#c0392b;border:1px solid #e6a9a2;background:#fff;border-radius:10px;padding:6px 14px;font-size:13px;cursor:pointer">清空全部配置</button></div>
<p class="hint">粘贴或拖入新配置会自动加入列表，点列表切换，✎ 改名、× 删除，「清空全部配置」会删掉所有保存的配置。配置只存在本机浏览器（localStorage），不上传；列表不显示私钥，截图不露出。共用电脑请用完删除。</p>
<label>第 2 步（可选）：粘贴一条前置节点（直连不通时二跳用，需支持 UDP）</label>
<textarea id="front" placeholder="不填也可以，二跳版会用占位地址，导入前记得换成自己的前置"></textarea>
<label>DNS64 开关</label>
<div>
<label class="switch" title="DNS64 开关"><input type="checkbox" id="dnsSwitch" autocomplete="off"><span class="slider"></span></label>
<span id="dnsLabel" style="font-weight:700">DNS64 已关（X 打不开时打开）</span>
<select id="dnsSel" disabled style="padding:6px 8px;font-size:13px">
<option value="auto" selected>自动（双 DNS64）</option>
<option value="ztvi">美国（ZTVI）</option>
<option value="nat64ash">美国阿什本</option>
<option value="level66">德国</option>
<option value="level66b">德国备用</option>
<option value="nat64nl">荷兰</option>
<option value="nat64uk">英国</option>
<option value="trex">芬兰坦佩雷</option>
<option value="nat64hel">芬兰赫尔辛基</option>
<option value="go6lab">斯洛文尼亚</option>
</select>
<span class="hint">默认关，用配置原来的 DNS。X 打不开时打开 DNS64，换地区或开关后会自动重新生成；在一键点亮软件里切换会自动重连，出口国家看 ip-go 的 IPv4 出口，IPv6 出口不变是正常的。</span>
</div>
<label>直连版（直接用）</label>
<textarea id="outDirect" class="out" readonly placeholder="粘贴配置后自动生成"></textarea>
<button id="copyDirect">复制直连版内容</button><button id="dlDirect" class="ghost">下载直连版</button>
<label>二跳版（直连不通时套前置）</label>
<p class="hint">直连不通时切二跳；在一键点亮软件里切换会自动重连，不用手动断开。</p>
<textarea id="outChain" class="out" readonly placeholder="粘贴配置后自动生成"></textarea>
<button id="copyChain">复制二跳版内容</button><button id="dlChain" class="ghost">下载二跳版</button>
<p class="hint">复制后新建记事本粘贴，另存为 1-直连测试.yaml / 2-二跳链式测试.yaml，保存类型选「所有文件」，编码 UTF-8，再导入 Clash Verge。导入后到「代理」页确认选中的是出口节点。</p>
<div id="copyMsg" class="hint"></div>
<p class="hint"><a class="btn" href="https://ip-go.com" target="_blank" rel="noopener" style="display:inline-block;background:linear-gradient(180deg,#ffffff,#e8f1fc);border:1px solid #9dbfdd;color:#1a5fb4;text-decoration:none;border-radius:12px;padding:10px 20px;box-shadow:0 3px 0 #9dbfdd,0 5px 10px rgba(22,60,110,.12)"><svg width="18" height="18" style="vertical-align:-4px;margin-right:6px;border-radius:4px" xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect x='3' y='3' width='506' height='506' rx='112' fill='#ffffff' stroke='#dbe4ec' stroke-width='6'/><path d='M208.1 434.7A185 185 0 0 1 104.5 149.9' fill='none' stroke='#d63a3a' stroke-width='51' stroke-linecap='round'/><path d='M104.5 149.9A185 185 0 0 1 407.5 149.9' fill='none' stroke='#f0b23e' stroke-width='51' stroke-linecap='round'/><path d='M407.5 149.9A185 185 0 0 1 303.9 434.7' fill='none' stroke='#159947' stroke-width='51' stroke-linecap='round'/><text x='256' y='298' font-family='Arial,Helvetica,sans-serif' font-weight='800' font-size='164' fill='#0b5fa5' text-anchor='middle'>IP</text><text x='260' y='350' font-family='Arial,Helvetica,sans-serif' font-weight='800' font-size='35' letter-spacing='8' fill='#159947' text-anchor='middle'>PURE</text></svg>查看IP</a></p>
</div>

<div class="card">
<h3>💡 点亮城市</h3>
<p class="hint">各城市直连实测统计：哪个城市通、哪个不通，一眼看清。数据来自大家匿名上报（默认开启，可随时关闭）。城市和运营商会自动读取填好，可修改或关闭上报；若已开代理，读到的可能是出口城市，请改成本地城市。</p>
<div id="cities"><p class="hint">加载中…</p></div>
<label>我也上报一条</label>
<input id="rCity" placeholder="城市，如 广州" maxlength="30">
<input id="rIsp" placeholder="运营商，如 电信" maxlength="30">
<select id="rPlatform"><option>GetIP</option><option>Route64</option><option>Proton</option><option>UnioHost</option><option>6Project</option><option>tahio</option><option>其他</option></select>
<select id="rOk"><option value="1">直连通</option><option value="0">直连不通</option></select>
<input id="rDelay" type="number" min="0" max="10000" placeholder="延迟 ms（可不填）">
<div id="rGeoNote" class="hint">正在自动读取城市和运营商…</div>
<div class="consent"><label style="font-weight:400;margin:0"><input type="checkbox" id="rConsent" checked autocomplete="off"> 连接后匿名上报城市、运营商、通不通、延迟，不传 IP 和私钥，可随时关闭。</label></div>
<button id="rSubmit">上报点亮</button>
<div id="rMsg" class="hint"></div>
</div>

<h2>免费平台收纳（按好用排序）</h2>
<div class="grid">
<div class="card"><span class="badge rank">第1名</span> <span class="badge">已实测直连成功</span><h3>GetIP</h3><p>台湾台北 / 彰化</p><p>每月 100GB，最多 5 条，3 个月免费续期；影音限速 5Mbps</p><p>实测延迟 380ms，纯净度 90，但 IP 定位显示美国</p><p><b>排序理由：</b>已实测直连成功，台湾近，每月100GB，纯小白首选</p><a class="btn" href="https://getip.online" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge rank">第2名</span> <span class="badge green">已实测直连</span><h3>Route64</h3><p>日本 / 美国 / 欧洲多国</p><p>不计量流量，设计 200M，免费 1 条；配置尾部 ping 行要删（本页自动删）</p><p>条款可随时限速，禁 BT 和多账号</p><p><b>排序理由：</b>不限量、设计200M、多国可选，已实测直连成功</p><a class="btn" href="https://route64.org" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge rank">第3名</span> <span class="badge grey">对照备选</span><h3>Proton VPN Free</h3><p>免费含日本 / 新加坡，不能选国家</p><p>无限流量，双栈不用改 DNS</p><p><b>排序理由：</b>双栈不用改DNS最省事，但不能选国家</p><a class="btn" href="https://protonvpn.com/free-vpn/pc" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge rank">第4名</span> <span class="badge orange">注册即开</span><h3>UnioHost</h3><p>法国，欧洲出口</p><p>免费 /56 网段，200M，无绑卡注册即开；欧洲延迟高</p><p><b>排序理由：</b>无绑卡注册即开，但法国远、延迟高</p><a class="btn" href="https://uniohost.net/en/ipv6-gratuit/" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge rank">第5名</span> <span class="badge orange">需审核</span><h3>6Project</h3><p>香港 / 东京 / 新加坡等 16 个节点</p><p>人工审核 1-24 小时，申请前先确认是否收费</p><p><b>排序理由：</b>有香港节点，但要等审核，申请前先确认收费</p><a class="btn" href="https://6project.org/request-ipv6" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge rank">第6名</span> <span class="badge grey">备选</span><h3>tahio</h3><p>挪威奥斯陆</p><p>免费 50M；标准端口 51820，大陆直连不利</p><p><b>排序理由：</b>挪威远、标准端口直连不利，垫底备用</p><a class="btn" href="https://tb.tahio.eu/" target="_blank" rel="noopener">打开官网</a></div>
<div class="card"><span class="badge">自有工具</span><h3>IP 纯净度检测</h3><p>查出口 IP 位置、纯净度、住宅/机房</p><p>连上节点后打开，看出口是不是你选的国家</p><a class="btn" href="https://ip-go.com" target="_blank" rel="noopener"><svg width="18" height="18" style="vertical-align:-4px;margin-right:6px;border-radius:4px" xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect x='3' y='3' width='506' height='506' rx='112' fill='#ffffff' stroke='#dbe4ec' stroke-width='6'/><path d='M208.1 434.7A185 185 0 0 1 104.5 149.9' fill='none' stroke='#d63a3a' stroke-width='51' stroke-linecap='round'/><path d='M104.5 149.9A185 185 0 0 1 407.5 149.9' fill='none' stroke='#f0b23e' stroke-width='51' stroke-linecap='round'/><path d='M407.5 149.9A185 185 0 0 1 303.9 434.7' fill='none' stroke='#159947' stroke-width='51' stroke-linecap='round'/><text x='256' y='298' font-family='Arial,Helvetica,sans-serif' font-weight='800' font-size='164' fill='#0b5fa5' text-anchor='middle'>IP</text><text x='260' y='350' font-family='Arial,Helvetica,sans-serif' font-weight='800' font-size='35' letter-spacing='8' fill='#159947' text-anchor='middle'>PURE</text></svg>查看IP</a></div>
</div>

<div class="card">
<h3>避坑名单</h3>
<p>akunssh：7 天到期，要反复重开。OpenTunnel：免费 WireGuard 已取消。tunnel64：WireGuard 是付费的。Hurricane Electric：SIT 协议不是 WireGuard，还要公网 IP。GhostTunnel / Karabro：本期不做。</p>
</div>
</div>
<p class="hint" style="text-align:center">仅供学习交流使用，请在下载后24小时内删除；不得用于违法用途，使用后果自负。</p>

<script>var DNS64_OPTIONS = {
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
};</script>
</body>
</html>`;
