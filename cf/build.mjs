// 把 src/ 拆分源码打包成单文件 _worker.js（手动部署复制粘贴用）。
// 用法：node build.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const page = read("./src/page.html")
  .replace("__PAGE_CSS__", () => read("./src/page.css").trimEnd())
  .replace("__PAGE_JS__", () => read("./src/convert.js") + read("./src/lightcity.js").trimEnd());
const out = read("./src/worker.js").trimEnd() +
  "\n\nconst PAGE = `" + page + "`;\n";
writeFileSync(new URL("./_worker.js", import.meta.url), out);
console.log("_worker.js built:", out.length, "bytes");
