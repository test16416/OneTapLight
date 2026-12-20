# CF 收纳页手动部署教程


收纳页 = 平台卡片 + 内嵌转换工具 + 点亮城市统计，一个 Cloudflare Worker 单文件搞定。

1. 登录 Cloudflare 控制台 → Workers → 创建 Worker，**名字自己随便敲一串随机字符，别照抄任何示例，不要带 wg/vpn/node/proxy/clash/free 等词**
2. 打开本仓库 `cf/_worker.js`，全选复制，粘贴到 Worker 编辑器，部署
3. 创建 KV 命名空间（名字同样随机），在 Worker 设置里绑定，变量名填 `CITY_KV`
4. 绑定自己的自定义域名
5. 验证：打开页面能转换配置；上报一条点亮城市，列表出现该城市

一键部署按钮：仓库公开后在此处补 Deploy to Cloudflare 按钮（占位）。一键失败时用上面的手动版，手动版是推荐路线。

