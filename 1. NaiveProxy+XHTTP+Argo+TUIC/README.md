## 📦 翼龙面板 Node.js 部署指南（内存 > 100MB）

单文件 `index.js` 支持 **NaiveProxy、xHTTP 直连、xHTTP-Argo 固定隧道、TUIC**。

### ✨ 核心特性

* **NaiveProxy（H2/H3）**：浏览器网络栈 + 域名证书，流量特征接近普通网页，适合做日常主力。
* **xHTTP 直连（H2/H3）**：上下行分离，H3 走 UDP，适合 TCP 晚高峰拥塞时使用。
* **xHTTP-Argo 固定隧道**：经 Cloudflare CDN 中转，无需公网端口；http2/quic 与连接数可调，CDN 边缘节点日志可见。
* **TUIC**：UDP 直连，晚高峰 TCP 拥塞时的备选。
* **自动证书**：DNS-01 + Cloudflare API 申请与续期，无需开放 80/443端口。
* **低内存优化**：自动识别面板内存配额，6 级自适应匹配 + 主动内存回收。
* **凭据自动生成**：UUID、用户名与密码随机生成并持久化，重启复用。

### 🧩 推荐组合

| 环境 | 推荐组合 |
|---|---|
| 128MB 低内存 | Argo 必选 + NaiveProxy-H3 或 xHTTP-H3 二选一 |
| 256MB 及以上 | NaiveProxy + xHTTP-H3 + Argo，可再加 TUIC |
| 无公网端口 | 只开 Argo 固定隧道 |
| 客户端不支持 NaiveProxy | xHTTP-H3 + Argo |

### 🚀 部署流程

1. 将 `index.js` 上传至面板根目录。确认面板启动命令为 `node index.js`。
2. 打开 `index.js` 顶部变量区，按需填写（也可填面板环境变量，同名即可）：
   * `CF_API_TOKEN`：Cloudflare API Token，只填一次，NaiveProxy / xHTTP / TUIC 共用，需有对应域名的 DNS 编辑权限。
   * **NaiveProxy**：`NAIVE_H2_PORT` / `NAIVE_H3_PORT` + `NAIVE_DOMAIN`。三者缺一不部署，无自签名模式。
   * **xHTTP 直连**：`XHTTP_H2_PORT` / `XHTTP_H3_PORT` + `XHTTP_DOMAIN`。域名留空则使用自签名证书。
   * **Argo 固定隧道**：`ARGO_DOMAIN` + `ARGO_AUTH`，缺一不部署，不支持临时隧道。
   * **TUIC**：`TUIC_PORT` + `TUIC_DOMAIN`。域名留空则使用自签名证书。
3. 开机，完成部署，复制Base64链接。
4. 节点链接已写入 `sub.txt`。


