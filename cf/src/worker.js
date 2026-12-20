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
