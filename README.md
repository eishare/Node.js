## 1. ✔ NaiveProxy-H2/H3 + xHTTP-H2/H3 + xHTTP Argo-H2/H3 强势抗封锁方案（推荐）


| 节点 | 路径 | 适合场景 |
|---|---|---|
| **NaiveProxy-H2/H3** | 标准UDP，浏览器网络栈 + 域名证书 | 日常主力，流量特征最接近普通网页，抗封锁 |
| **xHTTP-H2/H3** | 标准UDP | 上下行流量分离，弱代理特征 |
| **xHTTP Argo-H2/H3** | Cloudflare CDN 中转 | 无公网端口、直连IP被封、UDP被限速或阻断时 |

* **手动开关**：变量区填端口即部署、留空即关闭，协议与端口完全自选。
* **自动证书**：DNS-01 + Cloudflare API 申请与续期，无需开放 80/443端口。
* **双模Argo**：http2/quic 协议、隧道连接数手动切换。
* **低内存优化**：6 级内存自适应匹配 + 主动内存回收。

> 💡 128MB 低内存面板建议：Argo 必选，再从 NaiveProxy-H3 与 xHTTP-H3 中二选一，不要三路同时跑满。NaiveProxy 需客户端支持该协议（如 v2rayN、Hiddify、NekoBox）。

## 2/3. 💡 双模 Argo + TUIC 方案

TCP/UDP 双模 Argo 隧道 + TUIC 直连的黄金组合：Argo 解决 IP 被墙、无公网端口，TUIC 解决晚高峰 TCP 拥塞。隧道协议与连接数可手动切换，边缘节点可见，同样带 6 级内存自适应与主动回收。

> “Argo+TUIC-64MB”适用 64MB 低内存环境，如 Freecloudpanel。

## 4. ⚡ 直连 sing-box 三协议方案（备选）

* **单端口**：可选 Hysteria2 + REALITY 或 TUIC + REALITY 组合；
* **多端口（≥2 个）**：一键同时部署 Hysteria2 + TUIC v5 + VLESS-REALITY。

适合直连线路良好、UDP 极少被 QoS、且平台已开放外部映射端口的环境。


### 📌兼容环境测试记录（持续更新中......）


## 🌐 以下平台仅用于验证 Docker 容器与面板架构的兼容性：

|序 号| 平台名称 | 配置 (RAM / Disk / CPU) | 续期说明 |⚠️ 注意事项与网络限制 | 部署状态 |
|:---| :--- | :--- | :--- | :--- | :---: |
|1| **bonto.dev** | `512 MB` / `256 MB` / `50%` | ✅ 暂不需续期 |❌不开放 TCP/UDP 端口<br>✅**推荐xHTTP版Argo隧道+H3模式， 隧道协议必须：http2** |⏳ 测试中|
|2| **solare.cc** | `5 GB` / `25 GB` / `100%` | ✅ 保持活跃，暂不需续期 |✅推荐xHTTP版Argo隧道+H3模式，隧道协议http2x4条连接，直连NaiveProxy|🟡 创建服务器需排队 |
|3| **Katabump** | `308 MB` / `716 MB` / `25%` | 🔄 每 4 天手动续期 |✅推荐xHTTP版Argo隧道+H3模式，隧道协议quic，直连NaiveProxy|🟢 正常 |
|4| **Bot Hosting** | `256 MB` / `1 GB` / `20%` | 🔄 已迁移至新面板，每4天续期 |❌不开放 7844 端口<br>❌不支持Argo<br>✅推荐直连NaiveProxy |🟢 正常 |
|5| **Lunes Host** | `128 MB` / `512 MB` / `15%` | 🔄 每 15 天登录控制台=续期 |✅推荐xHTTP版Argo隧道+H3模式，隧道协议quic，直连NaiveProxy|🟢 正常 |
|6| **host-ship** | `512 MB` / `1 GB` / `50%` | 🔄 手动续费，最长30天 |❌已开始封代理|❌ 封代理 |
|7| **enzonic.com** | `512 MB` / `1 GB` / `100%` | 🔄 每7天手动续费 |✅推荐xHTTP版Argo隧道+H3模式，隧道协议http2x4条连接，直连NaiveProxy|🟢 正常 |
|8| **Pella.app** | `100 MB` / `5 GB` / `10%` | 🔄 每 24 小时手动续期 |❌不开放 TCP/UDP 端口<br>✅**推荐xHTTP版Argo隧道+H3模式， 隧道协议必须：http2** |🟡 遇停机restart即可|
|9| **Daki Hosting** | `512 MB` / `1 GB` / `50%` | 🔄 每 3手动续期 |❌不开放 TCP/UDP 端口<br>✅**推荐xHTTP版Argo隧道+H3模式， 隧道协议建议：http2** |🟡 等待免费入口开放中...|
|10| **Freecloudpanel** | `64 MB` / `64 MB` / `100%` | 🔄 每 30 天手动续期 |❌ 无人维护中 |❌ 无人维护中 |
|11| **Zenix.sg** | `1 GB` / `5 GB` / `50%` | 🔄 维持账号活跃度 | ⏳ 目前正在队列等待中... |⏳ 漫长排队等待❌创建失败 |
|12| **altare** | `4 GB` / `40 GB` / `125%` | 🔄 暂未发现需要续期 |✅推荐xHTTP版Argo隧道+H3模式，隧道协议quicx1条连接，备选TUIC|❌ 封代理 |
|13| **free.nodaroo.com** | `6 GB` / `50 GB` / `200%` | 🔄 测试中 |⚠️会自动重启+更换端口|❌ 封代理 |
|14| **botkeep.cloud** | `512 MB` / `512 MB` / `50%` | 🔄 测试中 |❌ 封代理|❌ 封代理 |


> 📌 **提示**：部分托管平台对 TCP / UDP 端口及代理协议（如 Cloudflare Argo）有严格限制，部署前请仔细核对平台规则。


---


<details>
<summary><b>⚖️ 免责声明 / Disclaimer (点击展开)</b></summary>

1. **使用范围**：本项目仅供网络研究、技术交流与学习使用，**严禁用于任何商业用途或违法违规行为**。
2. **合规提醒**：使用者须严格遵守当地法律法规。因违规使用产生的法律责任与开发者无关。
3. **滥用风险**：请遵守各平台TOS，若因违规或滥用导致账号封禁、数据丢失等后果，由使用者自行承担。
4. **开源约束**：任何人或组织在使用、二次开发或分发本项目时，即代表已知晓并同意本声明的所有条款。

</details>

---

### 📈 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=eishare/Node.js&type=Date)](https://star-history.com/#eishare/Node.js&Date)
