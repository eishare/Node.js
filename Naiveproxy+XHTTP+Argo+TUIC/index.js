#!/usr/bin/env node
{ const w = process.stderr.write; process.stderr.write = (chunk, ...args) => typeof chunk === 'string' && chunk.includes('DeprecationWarning') ? true : w.apply(process.stderr, [chunk, ...args]); }


// ========= NaiveProxy / xHTTP / TUIC / xHTTP 固定隧道 变量设置 =========

const CF_API_TOKEN = process.env.CF_API_TOKEN || "";                                  // Cloudflare API（只填一次，NaiveProxy/xHTTP/TUIC 可共用）

const NAIVE_H2_PORT = process.env.NAIVE_H2_PORT || "";                                // NaiveProxy 直连 TCP 端口（留空=不部署）
const NAIVE_H3_PORT = process.env.NAIVE_H3_PORT || "";                                // NaiveProxy 直连 UDP 端口（留空=不部署）
const NAIVE_DOMAIN = process.env.NAIVE_DOMAIN || "";                                  // NaiveProxy 域名（必填项，留空=不部署）

const XHTTP_H2_PORT = process.env.XHTTP_H2_PORT || "";                                // xHTTP 直连 TCP 端口（留空=不部署）
const XHTTP_H3_PORT = process.env.XHTTP_H3_PORT || "";                                // xHTTP 直连 UDP 端口（留空=不部署）
const XHTTP_DOMAIN = process.env.XHTTP_DOMAIN || "";                                  // xHTTP 域名（填入=使用域名证书；留空=使用自签证书）

const TUIC_PORT = process.env.TUIC_PORT || "";                                        // TUIC 直连 UDP 端口（留空=不部署）
const TUIC_DOMAIN = process.env.TUIC_DOMAIN || "";                                    // TUIC 域名（填入=使用域名证书；留空=使用自签证书）

// ----------------- Argo 固定隧道 -----------------
const ARGO_PORT = process.env.ARGO_PORT || "8001";                                    // 固定隧道回源端口（与服务URL端口一致 http://127.0.0.1:8001 不能与面板公网端口相同）

const ARGO_DOMAIN = process.env.ARGO_DOMAIN || "";                                    // 固定隧道域名（必须与 PORT/AUTH 同时具备才部署）

const ARGO_AUTH = process.env.ARGO_AUTH || "";                                        // 固定隧道 Token（必须与 PORT/DOMAIN 同时具备才部署）

const ARGO_PROTOCOL = process.env.ARGO_PROTOCOL || "http2";                           // http2 或 quic（http2=稳定+低占用 ；quic=响应快+占用略高）

const ARGO_CONNECTIONS = process.env.ARGO_CONNECTIONS || "4";                         // 隧道连接数量 （建议http2≤4 ；quic=1）

const CFIP = process.env.CFIP || "www.teamviewer.com";                                // 优选域名（备选 www.visa.com.hk  usa.visa.com  www.wto.org  www.shopify.com )


// ============================ 变量设置完成 ===============================

const CFPORT = process.env.CFPORT || 443;
const FILE_PATH = require("path").resolve(process.env.FILE_PATH || ".tmp");
const URL_FILE_PATH = require("path").resolve(process.env.URL_FILE_PATH || "sub.txt");

const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { spawn, execSync, execFile, execFileSync } = require("child_process");

let deploymentDone = false;
const log = (msg) => { if (!deploymentDone) process.stdout.write(msg + "\n"); };

process.on("uncaughtException", (err) => {
  try { log(`[警告] 未捕获异常（已忽略，继续运行）: ${err && err.message ? err.message : err}`); } catch (e) {}
});
process.on("unhandledRejection", (reason) => {
  try { log(`[警告] 未处理的 Promise 拒绝（已忽略，继续运行）: ${reason && reason.message ? reason.message : reason}`); } catch (e) {}
});


const iataMap = {
  HKG: "香港", TPE: "台湾", NRT: "日本", HND: "日本", KIX: "日本",
  ICN: "韩国", SIN: "新加坡", BKK: "泰国", MNL: "菲律宾", SGN: "越南",
  LAX: "美国", DFW: "美国", SJC: "美国", SEA: "美国", JFK: "美国", ORD: "美国",
  LHR: "英国", FRA: "德国", CDG: "法国", AMS: "荷兰", HEL: "芬兰"
};

function detectMemoryMB() {
  const hostMB = Math.round(os.totalmem() / 1024 / 1024);
  let limitMB = null;
  try {
    const constrained = typeof process.constrainedMemory === "function" ? process.constrainedMemory() : 0;
    if (constrained && constrained > 0) limitMB = Math.round(constrained / 1024 / 1024);
  } catch (e) {}
  if (!limitMB) {
    for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
      try {
        const raw = fs.readFileSync(file, "utf-8").trim();
        const bytes = Number(raw);
        if (raw !== "max" && Number.isFinite(bytes) && bytes > 0 && bytes < 1024 * 1024 * 1024 * 1024) {
          limitMB = Math.round(bytes / 1024 / 1024);
          break;
        }
      } catch (e) {}
    }
  }
  return { hostMB, limitMB: limitMB && limitMB < hostMB ? limitMB : null };
}
const detectedMemory = detectMemoryMB();
const totalMemMB = detectedMemory.limitMB || detectedMemory.hostMB;
const lowMemoryMode = totalMemMB <= 160;
let singboxMemLimit, xrayMemLimit, cloudflaredMemLimit, dynamicGOGC, dynamicProcs;

if (detectedMemory.limitMB) {
  if (totalMemMB <= 160) {
    singboxMemLimit = "20MiB"; xrayMemLimit = "32MiB"; cloudflaredMemLimit = "45MiB";
    dynamicGOGC = "300"; dynamicProcs = "1";
  } else if (totalMemMB < 256) {
    singboxMemLimit = "64MiB"; xrayMemLimit = "64MiB"; cloudflaredMemLimit = "96MiB";
    dynamicGOGC = "250"; dynamicProcs = "2";
  } else if (totalMemMB < 352) {
    singboxMemLimit = "96MiB"; xrayMemLimit = "96MiB"; cloudflaredMemLimit = "128MiB";
    dynamicGOGC = "220"; dynamicProcs = "2";
  } else if (totalMemMB < 448) {
    singboxMemLimit = "128MiB"; xrayMemLimit = "128MiB"; cloudflaredMemLimit = "160MiB";
    dynamicGOGC = "200"; dynamicProcs = "2";
  } else if (totalMemMB < 576) {
    singboxMemLimit = "160MiB"; xrayMemLimit = "160MiB"; cloudflaredMemLimit = "224MiB";
    dynamicGOGC = "200"; dynamicProcs = "2";
  } else {
    singboxMemLimit = "200MiB"; xrayMemLimit = "200MiB"; cloudflaredMemLimit = "350MiB";
    dynamicGOGC = "200"; dynamicProcs = process.env.GOMAXPROCS || "2";
  }
} else if (totalMemMB <= 160) {
  singboxMemLimit = "20MiB";
  xrayMemLimit = "32MiB";
  cloudflaredMemLimit = "45MiB";
  dynamicGOGC = "300";
  dynamicProcs = "1";
} else if (totalMemMB < 256) {
  singboxMemLimit = "40MiB";
  xrayMemLimit = "40MiB";
  cloudflaredMemLimit = "90MiB";
  dynamicGOGC = "250";
  dynamicProcs = "1";
} else if (totalMemMB < 352) {
  singboxMemLimit = "65MiB";
  xrayMemLimit = "65MiB";
  cloudflaredMemLimit = "130MiB";
  dynamicGOGC = "300";
  dynamicProcs = "1";
} else if (totalMemMB < 448) {
  singboxMemLimit = "65MiB";
  xrayMemLimit = "65MiB";
  cloudflaredMemLimit = "140MiB";
  dynamicGOGC = "220";
  dynamicProcs = "1";
} else if (totalMemMB < 576) {
  singboxMemLimit = "80MiB";
  xrayMemLimit = "80MiB";
  cloudflaredMemLimit = "160MiB";
  dynamicGOGC = "200";
  dynamicProcs = "1";
} else {
  singboxMemLimit = "200MiB";
  xrayMemLimit = "200MiB";
  cloudflaredMemLimit = "350MiB";
  dynamicGOGC = "200";
  dynamicProcs = process.env.GOMAXPROCS || "2";
}

const GO_BASE_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/TOKEN|AUTH|PASSWORD|SECRET/i.test(k))),
  GODEBUG: "madvdontneed=1,netdns=go,cgocheck=0",
  GOMAXPROCS: String(dynamicProcs),
  GOGC: String(dynamicGOGC)
};

log(`[内存] 面板配额 ${detectedMemory.limitMB ? `${detectedMemory.limitMB}MB` : "未检测到"}，宿主机 ${detectedMemory.hostMB}MB，按 ${totalMemMB}MB 分档，GOMEMLIMIT: Sing-box=${singboxMemLimit} Xray=${xrayMemLimit} cloudflared=${cloudflaredMemLimit}，GOGC=${dynamicGOGC}，GOMAXPROCS=${dynamicProcs}`);

if (!fs.existsSync(FILE_PATH)) fs.mkdirSync(FILE_PATH, { recursive: true });

const uuidFilePath = path.join(FILE_PATH, "uuid.txt");
const tuicPwdFilePath = path.join(FILE_PATH, "tuic_password.txt");
const naiveUuidFilePath = path.join(FILE_PATH, "naive_uuid.txt");
const seed = process.env.MACHINE_SEED || os.hostname() || "fixed-seed";

const genUUID = (s) => {
  const h = crypto.createHash("md5").update(s + "-uuid").digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-${(parseInt(h.slice(16,18), 16) & 0x3f | 0x80).toString(16)}${h.slice(18,20)}-${h.slice(20,32)}`;
};

let TUIC_PASSWORD = "";
if (fs.existsSync(tuicPwdFilePath)) {
  TUIC_PASSWORD = fs.readFileSync(tuicPwdFilePath, "utf-8").trim();
}
if (!/^[0-9a-f]{64}$/.test(TUIC_PASSWORD)) {
  const hadOldPassword = Boolean(TUIC_PASSWORD);
  TUIC_PASSWORD = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(tuicPwdFilePath, TUIC_PASSWORD, { encoding: "utf-8", mode: 0o600 });
  } catch (e) {}
  if (hadOldPassword) {
    log("[初始化] TUIC 密码已升级为随机 64 位，旧 TUIC 链接失效，请重新导入订阅。");
  }
}

let UUID = process.env.UUID;
if (!UUID) {
  if (fs.existsSync(uuidFilePath)) {
    UUID = fs.readFileSync(uuidFilePath, "utf-8").trim();
  } else {
    UUID = genUUID(seed);
    try {
      fs.writeFileSync(uuidFilePath, UUID, "utf-8");
    } catch (e) {}
  }
}
UUID = UUID.toLowerCase();

const XHTTP_PATH = `/${UUID}-xhttp`;          // Argo 回源路径（保持不变，旧 Argo 链接继续可用）
const XHTTP_H2_PATH = `/${UUID}-xh2`;         // xHTTP-H2 直连路径（同参考 sh 的 uuid-xh2）
const XHTTP_H3_PATH = `/${UUID}-xh3`;         // xHTTP-H3 直连路径（同参考 sh 的 uuid-xh3）

function getNaiveCredential() {
  let stored = "";
  if (fs.existsSync(naiveUuidFilePath)) {
    stored = fs.readFileSync(naiveUuidFilePath, "utf-8").trim();
  }
  const match = stored.match(/^([0-9a-f]{32}):([0-9a-f]{64})$/);
  if (match) {
    return { username: match[1], password: match[2] };
  }
  const username = crypto.randomBytes(16).toString("hex");   // 32 位
  const password = crypto.randomBytes(32).toString("hex");   // 64 位
  try {
    fs.writeFileSync(naiveUuidFilePath, `${username}:${password}`, { encoding: "utf-8", mode: 0o600 });
  } catch (e) {}
  if (stored) {
    log("[初始化] Naive 凭据已升级为随机 32 位用户名 + 64 位密码，旧 Naive 链接失效，请重新导入订阅。");
  }
  return { username, password };
}

function parsePort(value, label) {
  const raw = String(value === undefined || value === null ? "" : value).trim();
  if (raw === "" || raw === "0") return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    log(`[警告] ${label}="${raw}" 不是有效端口（1-65535），已跳过该协议。`);
    return null;
  }
  return port;
}

function normalizeDomain(value) {
  let domain = String(value || "").trim().toLowerCase();
  domain = domain.replace(/^https?:\/\//, "").split("/")[0].split(":")[0].replace(/\.$/, "");
  if (!domain) return "";
  if (domain.startsWith("*.")) return "";
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) return "";
  return domain;
}

function cleanSecret(value) {
  return String(value || "").trim().replace(/^["']|["']$/g, "").trim();
}

function formatHostForLink(host) {
  const h = String(host || "").trim();
  return h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
}

// ==================== 公网 IP 查询 ====================
function isPublicIP(ip) {
  const value = String(ip || "").trim();
  const version = net.isIP(value);
  if (version === 4) {
    const p = value.split(".").map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;
    if (p[0] === 169 && p[1] === 254) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 192 && p[1] === 0) return false;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return false;
    if (p[0] >= 224) return false;
    return true;
  }
  if (version === 6) {
    const lower = value.toLowerCase();
    if (lower === "::" || lower === "::1") return false;
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return false;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return false;
    if (lower.startsWith("2001:db8")) return false;
    return true;
  }
  return false;
}

function parseIpEchoResponse(body) {
  const text = String(body || "").trim();
  const traceMatch = text.match(/^ip=([^\s]+)$/m);
  const candidate = (traceMatch ? traceMatch[1] : text.split(/\s+/)[0] || "").trim();
  return isPublicIP(candidate) ? candidate : null;
}

let publicIpResolvePromise = null;
function resolvePublicIP() {
  if (publicIpResolvePromise) return publicIpResolvePromise;
  publicIpResolvePromise = (async () => {
    const serverIp = String(process.env.SERVER_IP || "").trim();
    if (serverIp && isPublicIP(serverIp)) {
      return { host: serverIp, source: "面板 SERVER_IP" };
    }

    const echoUrls = [
      "https://api.ipify.org",
      "https://ipv4.icanhazip.com",
      "https://checkip.amazonaws.com",
      "https://ipinfo.io/ip",
      "https://ifconfig.me/ip",
      "https://www.cloudflare.com/cdn-cgi/trace"
    ];
    const fetchOne = (url) => new Promise((resolve, reject) => {
      const req = https.get(url, { timeout: 4000, headers: { "User-Agent": "Mozilla/5.0" } }, (res) => {
        let data = "";
        res.on("data", (c) => data += c);
        res.on("end", () => {
          const ip = res.statusCode === 200 ? parseIpEchoResponse(data) : null;
          ip ? resolve(ip) : reject(new Error(`Invalid response from ${url}`));
        });
      });
      req.on("error", reject);
      req.on("timeout", () => { req.destroy(); reject(new Error(`Timeout ${url}`)); });
    });
    try {
      const ip = await Promise.any(echoUrls.map(fetchOne));
      return { host: ip, source: "自动查询" };
    } catch (e) {}

    try {
      for (const addrs of Object.values(os.networkInterfaces())) {
        for (const addr of addrs || []) {
          if (!addr.internal && isPublicIP(addr.address)) {
            return { host: addr.address, source: "本机网卡" };
          }
        }
      }
    } catch (e) {}

    return null;
  })();
  return publicIpResolvePromise;
}

let directHostCache = null;
async function getDirectHost() {
  if (directHostCache) return directHostCache;
  const resolved = await resolvePublicIP();
  if (resolved) {
    log(`[网络] 直连节点地址: ${resolved.host}（来源: ${resolved.source}）`);
    directHostCache = resolved.host;
    return directHostCache;
  }
  const fallbackDomain = normalizeDomain(TUIC_DOMAIN) || normalizeDomain(XHTTP_DOMAIN) || normalizeDomain(NAIVE_DOMAIN);
  if (fallbackDomain) {
    log(`[警告] 公网 IP 自动查询失败，节点地址回退使用直连域名 ${fallbackDomain}。`);
    directHostCache = fallbackDomain;
    return directHostCache;
  }
  log("[警告] 公网 IP 自动查询失败且未配置直连域名，节点地址暂用 127.0.0.1 占位，请检查面板网络后重启。");
  return "127.0.0.1";
}

function generateCertificates(keyPath, certPath) {
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) return;
  try {
    execSync(`openssl ecparam -genkey -name prime256v1 -out "${keyPath}" 2>/dev/null && openssl req -new -x509 -days 3650 -key "${keyPath}" -out "${certPath}" -subj "/CN=bing.com" 2>/dev/null`);
    fs.chmodSync(keyPath, 0o600);
  } catch (e) {}
}

const singboxPath = path.join(FILE_PATH, "singbox");
const webPath = path.join(FILE_PATH, "web");
const botPath = path.join(FILE_PATH, "bot");

const singboxConfigPath = path.join(FILE_PATH, "singbox_config.json");
const xrayConfigPath = path.join(FILE_PATH, "xray_config.json");
const certPath = path.join(FILE_PATH, "cert.pem");
const keyPath = path.join(FILE_PATH, "private.key");
const certsDir = path.join(FILE_PATH, "certs");
const acmeAccountKeyPath = path.join(FILE_PATH, "acme_account.key");
const singboxVersionFilePath = path.join(FILE_PATH, "singbox.version");
const xrayVersionFilePath = path.join(FILE_PATH, "xray.version");
const botVersionFilePath = path.join(FILE_PATH, "bot.version");

const archMap = {
  x64: { singbox: "amd64", xray: "64", cloudflared: "amd64" },
  arm64: { singbox: "arm64", xray: "arm64-v8a", cloudflared: "arm64" },
  aarch64: { singbox: "arm64", xray: "arm64-v8a", cloudflared: "arm64" },
  arm: { singbox: "armv7", xray: "arm32-v7a", cloudflared: "arm" }
};
const arch = archMap[os.arch()] || archMap.x64;
const XRAY_FALLBACK_VER = "26.10.31";
const GITHUB_PROXY = process.env.GITHUB_PROXY === undefined ? "https://ess.ieshare.workers.dev/" : process.env.GITHUB_PROXY;
const SINGBOX_FALLBACK_VER = "1.14.4";

const singboxUrlFor = (version) => `https://github.com/SagerNet/sing-box/releases/download/v${version}/sing-box-${version}-linux-${arch.singbox}.tar.gz`;
const xrayZipUrlFor = (version) => version === "latest"
  ? `https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-${arch.xray}.zip`
  : `https://github.com/XTLS/Xray-core/releases/download/v${version}/Xray-linux-${arch.xray}.zip`;
const cloudflaredUrlFor = (version) => version === "latest"
  ? `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch.cloudflared}`
  : `https://github.com/cloudflare/cloudflared/releases/download/${version}/cloudflared-linux-${arch.cloudflared}`;

let singboxProc = null;
let webProc = null;
let botProc = null;
let isExiting = false;

function downloadFileOnce(urlStr, targetPath, redirectLeft) {
  return new Promise((resolve, reject) => {
    const client = urlStr.startsWith("https") ? https : http;
    const req = client.get(urlStr, { headers: { "User-Agent": "Mozilla/5.0" } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (redirectLeft <= 0 || !res.headers.location) return reject(new Error(`重定向异常: HTTP ${res.statusCode}`));
        return downloadFileOnce(res.headers.location, targetPath, redirectLeft - 1).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const expected = Number(res.headers["content-length"] || 0);
      let received = 0;
      const file = fs.createWriteStream(targetPath);
      res.on("data", (chunk) => { received += chunk.length; });
      res.pipe(file);
      file.on("finish", () => {
        file.close(() => {
          if (expected > 0 && received !== expected) {
            try { fs.unlinkSync(targetPath); } catch (e) {}
            return reject(new Error(`下载不完整: ${received}/${expected} 字节`));
          }
          resolve();
        });
      });
      file.on("error", reject);
      res.on("error", reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error("下载超时（30 秒无数据）")));
    req.on("error", (err) => { try { fs.unlinkSync(targetPath); } catch (e) {} reject(err); });
  });
}

async function downloadFile(urlStr, targetPath, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await downloadFileOnce(urlStr, targetPath, 5);
      return;
    } catch (e) {
      lastError = e;
      if (attempt < maxAttempts) {
        log(`[下载] 第 ${attempt} 次下载失败（${e.message}），3 秒后重试...`);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }
  throw lastError;
}

async function downloadCoreFile(urlStr, targetPath, label) {
  try {
    await downloadFile(urlStr, targetPath, 2);
    return;
  } catch (directError) {
    const proxy = String(GITHUB_PROXY || "").trim();
    if (!proxy) throw directError;
    const proxyUrl = (proxy.endsWith("/") ? proxy : `${proxy}/`) + urlStr;
    log(`[下载] ${label} 直连 GitHub 失败（${directError.message}），切换代理下载...`);
    await downloadFile(proxyUrl, targetPath, 3);
    log(`[下载] ${label} 代理下载成功。`);
  }
}

// ==================== 域名证书：Cloudflare DNS-01 + Let's Encrypt ====================

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function httpsRequestText(urlStr, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: options.method || "GET",
      headers: Object.assign({ "User-Agent": "easyshare-node-panel" }, options.headers || {}),
      timeout: options.timeout || 30000
    }, (res) => {
      let data = "";
      res.setEncoding("utf-8");
      res.on("data", (c) => data += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error(`请求超时: ${url.hostname}`)); });
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function cloudflareApi(apiToken, method, apiPath, body) {
  const res = await httpsRequestText(`https://api.cloudflare.com/client/v4${apiPath}`, {
    method,
    timeout: 15000,
    headers: {
      "Authorization": `Bearer ${apiToken}`,
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = JSON.parse(res.body); } catch (e) {}
  if (!json || json.success !== true) {
    const detail = json && Array.isArray(json.errors) && json.errors.length
      ? json.errors.map((e) => `${e.code || ""} ${e.message || ""}`.trim()).join("; ")
      : `HTTP ${res.status}`;
    const err = new Error(`Cloudflare API 失败: ${detail}`);
    err.cfErrors = json && json.errors ? json.errors : [];
    throw err;
  }
  return json.result;
}

async function findCloudflareZoneId(apiToken, domain) {
  const labels = domain.split(".");
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join(".");
    const zones = await cloudflareApi(apiToken, "GET", `/zones?name=${encodeURIComponent(candidate)}&status=active&per_page=1`);
    if (Array.isArray(zones) && zones.length > 0 && zones[0].id) return zones[0].id;
  }
  throw new Error(`Cloudflare 账号下未找到域名 ${domain} 所在的 Zone，请检查域名与 API Token 权限`);
}

async function waitTxtPropagation(recordName, expectedValue) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    try {
      const res = await httpsRequestText(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(recordName)}&type=TXT`,
        { headers: { "Accept": "application/dns-json" }, timeout: 10000 }
      );
      const json = JSON.parse(res.body);
      const answers = Array.isArray(json.Answer) ? json.Answer : [];
      const found = answers.some((a) => String(a.data || "").replace(/"/g, "").trim() === expectedValue);
      if (found) return true;
    } catch (e) {}
    try {
      const resolver = new dns.promises.Resolver();
      resolver.setServers(["1.1.1.1", "8.8.8.8"]);
      const records = await resolver.resolveTxt(recordName);
      if (records.some((parts) => parts.join("") === expectedValue)) return true;
    } catch (e) {}
    await sleep(5000);
  }
  log(`[证书] TXT 记录 ${recordName} 在 180 秒内未确认传播，仍尝试提交验证...`);
  return false;
}

function loadOrCreateAcmeAccountKey() {
  if (fs.existsSync(acmeAccountKeyPath)) {
    const existing = fs.readFileSync(acmeAccountKeyPath, "utf-8");
    return crypto.createPrivateKey(existing);
  }
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(acmeAccountKeyPath, pem, { encoding: "utf-8", mode: 0o600 });
  try { fs.chmodSync(acmeAccountKeyPath, 0o600); } catch (e) {}
  return privateKey;
}

async function issueDomainCertViaDns01(domain, apiToken, destCertPath, destKeyPath) {
  const zoneId = await findCloudflareZoneId(apiToken, domain);
  const accountKey = loadOrCreateAcmeAccountKey();
  const accountJwk = crypto.createPublicKey(accountKey).export({ format: "jwk" });
  const thumbprint = b64url(crypto.createHash("sha256")
    .update(JSON.stringify({ crv: accountJwk.crv, kty: accountJwk.kty, x: accountJwk.x, y: accountJwk.y }))
    .digest());

  const directoryRes = await httpsRequestText("https://acme-v02.api.letsencrypt.org/directory");
  if (directoryRes.status !== 200) throw new Error(`获取 Let's Encrypt 目录失败: HTTP ${directoryRes.status}`);
  const directory = JSON.parse(directoryRes.body);

  let nonce = null;
  const refreshNonce = async () => {
    const res = await httpsRequestText(directory.newNonce, { method: "HEAD" });
    nonce = res.headers["replay-nonce"];
    if (!nonce) throw new Error("Let's Encrypt 未返回 Replay-Nonce");
  };
  await refreshNonce();

  let accountUrl = null;
  const acmePost = async (url, payload, useJwk) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const protectedHeader = { alg: "ES256", nonce, url };
      if (useJwk) protectedHeader.jwk = accountJwk;
      else protectedHeader.kid = accountUrl;
      const protectedB64 = b64url(Buffer.from(JSON.stringify(protectedHeader), "utf-8"));
      const payloadB64 = payload === "" ? "" : b64url(Buffer.from(JSON.stringify(payload), "utf-8"));
      const signingInput = `${protectedB64}.${payloadB64}`;
      const signature = crypto.sign("sha256", Buffer.from(signingInput, "ascii"), {
        key: accountKey,
        dsaEncoding: "ieee-p1363"
      });
      const res = await httpsRequestText(url, {
        method: "POST",
        headers: { "Content-Type": "application/jose+json" },
        body: JSON.stringify({ protected: protectedB64, payload: payloadB64, signature: b64url(signature) })
      });
      if (res.headers["replay-nonce"]) nonce = res.headers["replay-nonce"];
      let json = null;
      try { json = JSON.parse(res.body); } catch (e) {}
      if (res.status >= 200 && res.status < 300) return { res, json };
      const problemType = json && json.type ? String(json.type) : "";
      if (problemType.includes("badNonce") && attempt < 2) {
        await refreshNonce();
        continue;
      }
      const detail = json && json.detail ? json.detail : res.body.slice(0, 200);
      throw new Error(`ACME 请求失败 (${res.status} ${problemType}): ${detail}`);
    }
    throw new Error("ACME 请求失败: nonce 重试次数已用完");
  };

  const account = await acmePost(directory.newAccount, {
    termsOfServiceAgreed: true,
    contact: [`mailto:admin@${domain}`]
  }, true);
  accountUrl = account.res.headers.location;
  if (!accountUrl) throw new Error("Let's Encrypt 未返回账号地址");

  const order = await acmePost(directory.newOrder, {
    identifiers: [{ type: "dns", value: domain }]
  }, false);
  const orderUrl = order.res.headers.location;
  let orderObj = order.json;
  if (!orderUrl || !orderObj || !Array.isArray(orderObj.authorizations) || orderObj.authorizations.length === 0) {
    throw new Error("Let's Encrypt 订单创建异常");
  }

  const authzUrl = orderObj.authorizations[0];
  const authz = (await acmePost(authzUrl, "", false)).json;
  const challenge = (authz.challenges || []).find((c) => c.type === "dns-01");
  if (!challenge) throw new Error("Let's Encrypt 未提供 dns-01 验证方式");

  const txtValue = b64url(crypto.createHash("sha256")
    .update(`${challenge.token}.${thumbprint}`, "ascii").digest());
  const recordName = `_acme-challenge.${domain}`;

  let txtRecordId = null;
  const destDir = path.dirname(destCertPath);
  const tmpDir = path.join(destDir, `.acme-tmp-${process.pid}-${Date.now()}`);

  try {
    try {
      const created = await cloudflareApi(apiToken, "POST", `/zones/${zoneId}/dns_records`, {
        type: "TXT",
        name: recordName,
        content: txtValue,
        ttl: 60
      });
      txtRecordId = created && created.id ? created.id : null;
    } catch (e) {
      const existing = await cloudflareApi(apiToken, "GET",
        `/zones/${zoneId}/dns_records?type=TXT&name=${encodeURIComponent(recordName)}&per_page=100`);
      const match = (Array.isArray(existing) ? existing : []).find((r) => String(r.content || "").replace(/"/g, "") === txtValue);
      if (!match) throw e;
      txtRecordId = match.id;
    }
    log(`[证书] 已在 Cloudflare 添加 TXT 记录 ${recordName}，等待传播...`);
    await waitTxtPropagation(recordName, txtValue);

    await acmePost(challenge.url, {}, false);

    let authzStatus = authz.status;
    const authzDeadline = Date.now() + 180000;
    while (authzStatus === "pending" || authzStatus === "processing") {
      if (Date.now() > authzDeadline) throw new Error("域名验证超时");
      await sleep(3000);
      authzStatus = (await acmePost(authzUrl, "", false)).json.status;
    }
    if (authzStatus !== "valid") throw new Error(`域名验证未通过，状态: ${authzStatus}`);

    const orderDeadline = Date.now() + 120000;
    while (orderObj.status === "pending" || orderObj.status === "processing") {
      if (Date.now() > orderDeadline) throw new Error("等待订单就绪超时");
      await sleep(3000);
      orderObj = (await acmePost(orderUrl, "", false)).json;
    }
    if (orderObj.status !== "ready" && orderObj.status !== "valid") {
      throw new Error(`订单状态异常: ${orderObj.status}`);
    }

    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpKeyPath = path.join(tmpDir, "private.key");
    const tmpCsrPath = path.join(tmpDir, "request.csr");
    execFileSync("openssl", ["ecparam", "-genkey", "-name", "prime256v1", "-out", tmpKeyPath], { stdio: "ignore" });
    try {
      execFileSync("openssl", ["req", "-new", "-key", tmpKeyPath, "-out", tmpCsrPath,
        "-subj", `/CN=${domain}`, "-addext", `subjectAltName=DNS:${domain}`], { stdio: "ignore" });
    } catch (e) {
      const cnfPath = path.join(tmpDir, "csr.cnf");
      fs.writeFileSync(cnfPath, [
        "[req]",
        "distinguished_name = dn",
        "req_extensions = ext",
        "prompt = no",
        "[dn]",
        `CN = ${domain}`,
        "[ext]",
        `subjectAltName = DNS:${domain}`,
        ""
      ].join("\n"), "utf-8");
      execFileSync("openssl", ["req", "-new", "-key", tmpKeyPath, "-out", tmpCsrPath, "-config", cnfPath], { stdio: "ignore" });
    }
    const csrDer = execFileSync("openssl", ["req", "-in", tmpCsrPath, "-outform", "DER"]);

    orderObj = (await acmePost(orderObj.finalize, { csr: b64url(csrDer) }, false)).json;
    const finalizeDeadline = Date.now() + 120000;
    while (orderObj.status === "processing" || orderObj.status === "pending") {
      if (Date.now() > finalizeDeadline) throw new Error("证书签发超时");
      await sleep(3000);
      orderObj = (await acmePost(orderUrl, "", false)).json;
    }
    if (orderObj.status !== "valid" || !orderObj.certificate) {
      throw new Error(`证书签发未完成，订单状态: ${orderObj.status}`);
    }

    const certRes = await acmePost(orderObj.certificate, "", false);
    const fullchain = certRes.res.body;
    if (!fullchain.includes("BEGIN CERTIFICATE")) throw new Error("下载到的证书内容异常");

    const tmpCertPath = path.join(tmpDir, "fullchain.cer");
    fs.writeFileSync(tmpCertPath, fullchain, "utf-8");
    fs.mkdirSync(destDir, { recursive: true });
    fs.renameSync(tmpKeyPath, destKeyPath);
    try { fs.chmodSync(destKeyPath, 0o600); } catch (e) {}
    fs.renameSync(tmpCertPath, destCertPath);
  } finally {
    if (txtRecordId) {
      try { await cloudflareApi(apiToken, "DELETE", `/zones/${zoneId}/dns_records/${txtRecordId}`); } catch (e) {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

function inspectDomainCert(domain, certFile, keyFile) {
  try {
    if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return null;
    const cert = new crypto.X509Certificate(fs.readFileSync(certFile));
    const san = String(cert.subjectAltName || "");
    const sanDomains = san.split(",").map((s) => s.trim().replace(/^DNS:/i, "").toLowerCase());
    if (!sanDomains.includes(domain)) return null;
    const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile, "utf-8"));
    if (!cert.checkPrivateKey(privateKey)) return null;
    return { validFrom: new Date(cert.validFrom), validTo: new Date(cert.validTo) };
  } catch (e) {
    return null;
  }
}

const domainCertRegistry = new Map();

async function ensureDomainCert(domain, apiToken, service) {
  const certDir = path.join(certsDir, domain);
  const domainCertPath = path.join(certDir, "fullchain.cer");
  const domainKeyPath = path.join(certDir, "private.key");

  let entry = domainCertRegistry.get(domain);
  if (!entry) {
    entry = { apiToken, certPath: domainCertPath, keyPath: domainKeyPath, services: new Set() };
    domainCertRegistry.set(domain, entry);
  }
  if (apiToken) entry.apiToken = apiToken;
  if (service) entry.services.add(service);

  const existing = inspectDomainCert(domain, domainCertPath, domainKeyPath);
  const now = Date.now();
  if (existing && existing.validTo.getTime() - now > 30 * 24 * 3600 * 1000) {
    log(`[证书] 复用域名 ${domain} 的现有证书（到期 ${existing.validTo.toISOString().slice(0, 10)}）。`);
    return { certPath: domainCertPath, keyPath: domainKeyPath, issued: false };
  }

  log(`[证书] 正在为域名 ${domain} 通过 Cloudflare DNS-01 申请/续期证书，首次可能需要 1-2 分钟...`);
  try {
    await issueDomainCertViaDns01(domain, entry.apiToken, domainCertPath, domainKeyPath);
  } catch (e) {
    if (existing && existing.validTo.getTime() > now) {
      log(`[证书] ${domain} 续期失败（${e.message}），继续使用现有证书（到期 ${existing.validTo.toISOString().slice(0, 10)}）。`);
      return { certPath: domainCertPath, keyPath: domainKeyPath, issued: false };
    }
    throw e;
  }

  const issued = inspectDomainCert(domain, domainCertPath, domainKeyPath);
  if (!issued) throw new Error(`域名 ${domain} 证书已下载但校验失败`);
  log(`[证书] 域名 ${domain} 证书申请成功（到期 ${issued.validTo.toISOString().slice(0, 10)}）。`);
  return { certPath: domainCertPath, keyPath: domainKeyPath, issued: true };
}

let certRenewalRunning = false;
function startCertRenewalTimer() {
  if (domainCertRegistry.size === 0) return;
  const timer = setInterval(async () => {
    if (isExiting || certRenewalRunning) return;
    certRenewalRunning = true;
    try {
      for (const [domain, entry] of domainCertRegistry.entries()) {
        try {
          const result = await ensureDomainCert(domain, entry.apiToken, null);
          if (result.issued) {
            if (entry.services.has("singbox") && singboxProc) {
              log("[证书] 重启 Sing-box 以加载新证书...");
              try { singboxProc.kill("SIGKILL"); } catch (e) {}
            }
            if (entry.services.has("xray") && webProc) {
              log("[证书] 重启 Xray 以加载新证书...");
              try { webProc.kill("SIGKILL"); } catch (e) {}
            }
          }
        } catch (e) {
          log(`[证书] ${domain} 自动续期检查失败: ${e.message}`);
        }
      }
    } finally {
      certRenewalRunning = false;
    }
  }, 24 * 3600 * 1000);
  if (timer.unref) timer.unref();
}

function validateCoreConfig(binary, args, label) {
  return new Promise((resolve) => {
    execFile(binary, args, { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message).trim().split("\n").filter(Boolean).slice(-5).join(" | ");
        log(`[警告] ${label} 配置检查未通过: ${detail}`);
      }
      resolve(!err);
    });
  });
}

function forwardProcessStderr(proc, label) {
  if (!proc || !proc.stderr) return;
  let lines = 0;
  let buffer = "";
  proc.stderr.on("data", (chunk) => {
    if (deploymentDone) return;
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line && lines < 20) {
        log(`[${label}] ${line}`);
        lines++;
      }
    }
    if (buffer.length > 8192) buffer = "";
  });
}

async function installSingBoxBinary(version, destPath) {
  const tempTar = path.join(FILE_PATH, "singbox.tar.gz");
  await downloadCoreFile(singboxUrlFor(version), tempTar, "Sing-box");
  execSync(`tar -xzf "${tempTar}" -C "${FILE_PATH}" --wildcards "*/sing-box" --strip-components=1 || tar -xzf "${tempTar}" -C "${FILE_PATH}" sing-box`);
  const extractedPath = path.join(FILE_PATH, "sing-box");
  try { fs.unlinkSync(tempTar); } catch (e) {}
  if (!fs.existsSync(extractedPath)) {
    throw new Error("Sing-box 解压执行完毕，但未在目录中找到目标二进制文件。");
  }
  if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  fs.renameSync(extractedPath, destPath);
  fs.chmodSync(destPath, 0o775);
  try {
    const versionOut = execFileSync(destPath, ["version"], { timeout: 10000 }).toString().split("\n")[0];
    log(`[Sing-box] 二进制验证通过: ${versionOut}`);
  } catch (e) {
    throw new Error(`Sing-box 二进制无法在本机执行（架构 ${os.arch()}）: ${e.message}`);
  }
  return validateCoreConfig(destPath, ["check", "-c", singboxConfigPath], "Sing-box");
}

let singboxUpdateChecked = false;
let singboxRolledBack = false;
let singboxStartedAt = 0;

async function ensureSingBoxLatest() {
  const hasBinary = fs.existsSync(singboxPath);
  if (singboxUpdateChecked && hasBinary) return;
  singboxUpdateChecked = true;

  let installedVersion = "";
  try { installedVersion = fs.readFileSync(singboxVersionFilePath, "utf-8").trim(); } catch (e) {}

  let latestVersion = null;
  try {
    latestVersion = await fetchLatestVersion("SagerNet/sing-box", "Sing-box");
  } catch (e) {
    log(`[Sing-box] 查询最新版失败（${e.message}），${hasBinary ? `继续使用现有版本 ${installedVersion || "(未知)"}` : `改用固定版本 v${SINGBOX_FALLBACK_VER}`}。`);
  }

  if (hasBinary && latestVersion && installedVersion === latestVersion) {
    log(`[Sing-box] 已是最新版 v${latestVersion}。`);
    return;
  }

  const targetVersion = latestVersion || SINGBOX_FALLBACK_VER;
  const tempBinaryPath = `${singboxPath}.new`;
  try {
    log(`正在下载 Sing-box v${targetVersion}...`);
    const configOk = await installSingBoxBinary(targetVersion, tempBinaryPath);
    if (!configOk) {
      try { fs.unlinkSync(tempBinaryPath); } catch (e) {}
      if (hasBinary) {
        log(`[警告] Sing-box v${targetVersion} 未通过配置检查，继续使用现有版本 ${installedVersion || "(未知)"}。`);
        return;
      }
      throw new Error(`Sing-box v${targetVersion} 未通过配置检查且本地无旧版可用`);
    }
    if (hasBinary) {
      try { fs.copyFileSync(singboxPath, `${singboxPath}.bak`); } catch (e) {}
      try { fs.writeFileSync(`${singboxVersionFilePath}.bak`, installedVersion, "utf-8"); } catch (e) {}
      fs.unlinkSync(singboxPath);
    }
    fs.renameSync(tempBinaryPath, singboxPath);
    try { fs.writeFileSync(singboxVersionFilePath, targetVersion, "utf-8"); } catch (e) {}
    log(`[Sing-box] 已更新到 v${targetVersion}。`);
  } catch (e) {
    try { fs.unlinkSync(tempBinaryPath); } catch (err) {}
    if (hasBinary) {
      log(`[警告] Sing-box 更新失败（${e.message}），继续使用现有版本 ${installedVersion || "(未知)"}。`);
      return;
    }
    if (targetVersion === SINGBOX_FALLBACK_VER) throw e;
    log(`[警告] Sing-box v${targetVersion} 下载失败（${e.message}），回退固定版本 v${SINGBOX_FALLBACK_VER}...`);
    await installSingBoxBinary(SINGBOX_FALLBACK_VER, singboxPath);
    try { fs.writeFileSync(singboxVersionFilePath, SINGBOX_FALLBACK_VER, "utf-8"); } catch (err) {}
  }
}

async function startSingBox() {
  if (isExiting) return;
  try {
    await ensureSingBoxLatest();
    fs.chmodSync(singboxPath, 0o775);
    await validateCoreConfig(singboxPath, ["check", "-c", singboxConfigPath], "Sing-box");

    singboxStartedAt = Date.now();
    singboxProc = spawn(singboxPath, ["run", "-c", singboxConfigPath], {
      env: Object.assign({}, GO_BASE_ENV, { GOMEMLIMIT: singboxMemLimit }),
      stdio: ["ignore", "ignore", "pipe"],
      detached: true
    });
    forwardProcessStderr(singboxProc, "Sing-box");

    singboxProc.on("exit", (code) => {
      if (isExiting) return;
      const backupPath = `${singboxPath}.bak`;
      if (!singboxRolledBack && code && Date.now() - singboxStartedAt < 15000 && fs.existsSync(backupPath)) {
        singboxRolledBack = true;
        try {
          fs.copyFileSync(backupPath, singboxPath);
          fs.chmodSync(singboxPath, 0o775);
          const backupVersion = fs.readFileSync(`${singboxVersionFilePath}.bak`, "utf-8").trim();
          fs.writeFileSync(singboxVersionFilePath, backupVersion, "utf-8");
          log(`[警告] Sing-box 新版启动后立即退出 (code: ${code})，已自动回退旧版 ${backupVersion ? `v${backupVersion}` : ""}，3秒后拉起...`);
        } catch (e) {
          log(`[警告] Sing-box 意外退出 (code: ${code})，回退旧版失败: ${e.message}，3秒后自动拉起...`);
        }
      } else {
        log(`[警告] Sing-box 意外退出 (code: ${code})，3秒后自动拉起...`);
      }
      setTimeout(() => { startSingBox().catch(e => log(`[保活错误] ${e.message}`)); }, 3000);
    });

  } catch (err) {
    log(`[错误] Sing-box 启动失败: ${err.message}，5秒后重试...`);
    if (!isExiting) setTimeout(startSingBox, 5000);
  }
}

function fetchLatestVersionOnce(urlStr, parseBody, repo) {
  return new Promise((resolve, reject) => {
    const req = https.get(urlStr, {
      headers: { "User-Agent": "Mozilla/5.0" },
      timeout: 10000
    }, (res) => {
      const location = res.headers.location || "";
      const locationMatch = location.match(/\/releases\/tag\/v?([^/]+)/);
      if (locationMatch) {
        res.resume();
        return resolve(locationMatch[1]);
      }
      if (!parseBody) {
        res.resume();
        return reject(new Error(`无法解析最新版重定向: HTTP ${res.statusCode}`));
      }
      let body = "";
      res.setEncoding("utf-8");
      res.on("data", (chunk) => { if (body.length < 512 * 1024) body += chunk; });
      res.on("end", () => {
        const match = body.match(new RegExp(`/${repo}/releases/tag/v?([0-9][^/"< ]*)`));
        if (match) resolve(match[1]);
        else reject(new Error(`代理查询无法解析最新版: HTTP ${res.statusCode}`));
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("查询最新版超时")); });
  });
}

async function fetchLatestVersion(repo, label) {
  const latestUrl = `https://github.com/${repo}/releases/latest`;
  try {
    return await fetchLatestVersionOnce(latestUrl, false, repo);
  } catch (directError) {
    const proxy = String(GITHUB_PROXY || "").trim();
    if (!proxy) throw directError;
    log(`[${label}] 直连查询最新版失败（${directError.message}），切换代理查询...`);
    return fetchLatestVersionOnce((proxy.endsWith("/") ? proxy : `${proxy}/`) + latestUrl, true, repo);
  }
}

async function installXrayBinary(zipUrl, destPath) {
  const tempZip = path.join(FILE_PATH, "xray.zip");
  await downloadCoreFile(zipUrl, tempZip, "Xray");
  const zipHead = Buffer.alloc(2);
  const zipFd = fs.openSync(tempZip, "r");
  fs.readSync(zipFd, zipHead, 0, 2, 0);
  fs.closeSync(zipFd);
  if (zipHead.toString("ascii") !== "PK" || fs.statSync(tempZip).size < 1024 * 1024) {
    try { fs.unlinkSync(tempZip); } catch (e) {}
    throw new Error("Xray 下载文件校验失败（不是有效的 zip 包，可能被面板网络拦截）");
  }
  const extractScriptPath = path.join(FILE_PATH, "extract.py");
  const pyCode = `
import zipfile, sys
try:
    with zipfile.ZipFile(sys.argv[1], 'r') as z:
        z.extract('xray', sys.argv[2])
    print("SUCCESS")
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
    sys.exit(1)
`;
  fs.writeFileSync(extractScriptPath, pyCode, "utf-8");
  let extracted = false;
  try {
    execSync(`unzip -o -q "${tempZip}" xray -d "${FILE_PATH}"`, { stdio: "ignore" });
    extracted = true;
  } catch (e) {}
  if (!extracted) {
    for (const py of ["python3", "python"]) {
      try {
        execSync(`${py} "${extractScriptPath}" "${tempZip}" "${FILE_PATH}"`, { stdio: "ignore" });
        extracted = true;
        break;
      } catch (e) {}
    }
  }
  try { fs.unlinkSync(extractScriptPath); } catch (e) {}
  try { fs.unlinkSync(tempZip); } catch (e) {}
  if (!extracted) {
    throw new Error("当前环境既没有 unzip 命令，也没有可用的 python3/python 环境，无法解压 Xray！");
  }
  const extractedPath = path.join(FILE_PATH, "xray");
  if (!fs.existsSync(extractedPath)) {
    throw new Error("Xray 解压执行完毕，但未在目录中找到目标二进制文件。");
  }
  if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  fs.renameSync(extractedPath, destPath);
  fs.chmodSync(destPath, 0o775);
  try {
    const versionOut = execFileSync(destPath, ["version"], { timeout: 10000 }).toString().split("\n")[0];
    log(`[Xray] 二进制验证通过: ${versionOut}`);
  } catch (e) {
    throw new Error(`Xray 二进制无法在本机执行（架构 ${os.arch()}）: ${e.message}`);
  }
  return validateCoreConfig(destPath, ["run", "-test", "-c", xrayConfigPath], "Xray");
}

let xrayUpdateChecked = false;
let xrayRolledBack = false;
let webStartedAt = 0;

async function ensureXrayLatest() {
  const hasBinary = fs.existsSync(webPath);
  if (xrayUpdateChecked && hasBinary) return;
  xrayUpdateChecked = true;

  let installedVersion = "";
  try { installedVersion = fs.readFileSync(xrayVersionFilePath, "utf-8").trim(); } catch (e) {}

  let latestVersion = null;
  try {
    latestVersion = await fetchLatestVersion("XTLS/Xray-core", "Xray");
  } catch (e) {
    log(`[Xray] 查询最新版失败（${e.message}），${hasBinary ? `继续使用现有版本 ${installedVersion || "(未知)"}` : "改走 latest 直链下载"}。`);
  }

  if (hasBinary && latestVersion && installedVersion === latestVersion) {
    log(`[Xray] 已是最新版 v${latestVersion}。`);
    return;
  }

  const targetVersion = latestVersion || "latest";
  const tempBinaryPath = `${webPath}.new`;
  try {
    log(`正在下载 Xray-core ${latestVersion ? `v${latestVersion}` : "(latest)"}...`);
    const configOk = await installXrayBinary(xrayZipUrlFor(targetVersion), tempBinaryPath);
    if (!configOk) {
      try { fs.unlinkSync(tempBinaryPath); } catch (e) {}
      if (hasBinary) {
        log(`[警告] Xray ${latestVersion ? `v${latestVersion}` : "latest"} 未通过配置检查，继续使用现有版本 ${installedVersion || "(未知)"}。`);
        return;
      }
      throw new Error("Xray latest 未通过配置检查且本地无旧版可用");
    }
    if (hasBinary) {
      try { fs.copyFileSync(webPath, `${webPath}.bak`); } catch (e) {}
      try { fs.writeFileSync(`${xrayVersionFilePath}.bak`, installedVersion, "utf-8"); } catch (e) {}
      fs.unlinkSync(webPath);
    }
    fs.renameSync(tempBinaryPath, webPath);
    try { fs.writeFileSync(xrayVersionFilePath, targetVersion, "utf-8"); } catch (e) {}
    log(`[Xray] 已更新到 ${latestVersion ? `v${latestVersion}` : "latest"}。`);
  } catch (e) {
    try { fs.unlinkSync(tempBinaryPath); } catch (err) {}
    if (hasBinary) {
      log(`[警告] Xray 更新失败（${e.message}），继续使用现有版本 ${installedVersion || "(未知)"}。`);
      return;
    }
    log(`[警告] Xray latest 下载失败（${e.message}），回退固定版本 v${XRAY_FALLBACK_VER}...`);
    await installXrayBinary(xrayZipUrlFor(XRAY_FALLBACK_VER), webPath);
    try { fs.writeFileSync(xrayVersionFilePath, XRAY_FALLBACK_VER, "utf-8"); } catch (err) {}
  }
}

async function startXray() {
  if (isExiting) return;
  try {
    await ensureXrayLatest();
    fs.chmodSync(webPath, 0o775);
    await validateCoreConfig(webPath, ["run", "-test", "-c", xrayConfigPath], "Xray");

    webStartedAt = Date.now();
    webProc = spawn(webPath, ["run", "-c", xrayConfigPath], {
      env: Object.assign({}, GO_BASE_ENV, { GOMEMLIMIT: xrayMemLimit }),
      stdio: ["ignore", "ignore", "pipe"],
      detached: true
    });
    forwardProcessStderr(webProc, "Xray");

    webProc.on("exit", (code, signal) => {
      if (isExiting) return;
      const backupPath = `${webPath}.bak`;
      if (!xrayRolledBack && code && Date.now() - webStartedAt < 15000 && fs.existsSync(backupPath)) {
        xrayRolledBack = true;
        try {
          fs.copyFileSync(backupPath, webPath);
          fs.chmodSync(webPath, 0o775);
          const backupVersion = fs.readFileSync(`${xrayVersionFilePath}.bak`, "utf-8").trim();
          fs.writeFileSync(xrayVersionFilePath, backupVersion, "utf-8");
          log(`[警告] Xray 新版启动后立即退出 (code: ${code})，已自动回退旧版 ${backupVersion ? `v${backupVersion}` : ""}，3秒后拉起...`);
        } catch (e) {
          log(`[警告] Xray 意外退出 (code: ${code})，回退旧版失败: ${e.message}，3秒后自动拉起...`);
        }
      } else {
        log(`[警告] Xray 意外退出 (code: ${code})，3秒后自动拉起...`);
      }
      setTimeout(() => { startXray().catch(e => log(`[保活错误] ${e.message}`)); }, 3000);
    });

  } catch (err) {
    log(`[错误] Xray 启动失败: ${err.message}，5秒后重试...`);
    if (!isExiting) setTimeout(startXray, 5000);
  }
}

let botUpdateChecked = false;
let botRolledBack = false;
let botStartedAt = 0;

async function ensureCloudflaredLatest() {
  const hasBinary = fs.existsSync(botPath);
  if (botUpdateChecked && hasBinary) return;
  botUpdateChecked = true;

  let installedVersion = "";
  try { installedVersion = fs.readFileSync(botVersionFilePath, "utf-8").trim(); } catch (e) {}

  let latestVersion = null;
  try {
    latestVersion = await fetchLatestVersion("cloudflare/cloudflared", "cloudflared");
  } catch (e) {
    log(`[cloudflared] 查询最新版失败（${e.message}），${hasBinary ? `继续使用现有版本 ${installedVersion || "(未知)"}` : "改走 latest 直链下载"}。`);
  }

  if (hasBinary && latestVersion && installedVersion === latestVersion) {
    log(`[cloudflared] 已是最新版 ${latestVersion}。`);
    return;
  }

  const targetVersion = latestVersion || "latest";
  const tempBinaryPath = `${botPath}.new`;
  try {
    log(`正在下载 Cloudflared ${latestVersion || "(latest)"}...`);
    await downloadCoreFile(cloudflaredUrlFor(targetVersion), tempBinaryPath, "cloudflared");
    fs.chmodSync(tempBinaryPath, 0o775);
    const versionOut = execFileSync(tempBinaryPath, ["--version"], { timeout: 10000 }).toString().split("\n")[0];
    log(`[cloudflared] 二进制验证通过: ${versionOut}`);
    if (hasBinary) {
      try { fs.copyFileSync(botPath, `${botPath}.bak`); } catch (e) {}
      try { fs.writeFileSync(`${botVersionFilePath}.bak`, installedVersion, "utf-8"); } catch (e) {}
      fs.unlinkSync(botPath);
    }
    fs.renameSync(tempBinaryPath, botPath);
    try { fs.writeFileSync(botVersionFilePath, targetVersion, "utf-8"); } catch (e) {}
    log(`[cloudflared] 已更新到 ${latestVersion || "latest"}。`);
  } catch (e) {
    try { fs.unlinkSync(tempBinaryPath); } catch (err) {}
    if (hasBinary) {
      log(`[警告] cloudflared 更新失败（${e.message}），继续使用现有版本 ${installedVersion || "(未知)"}。`);
      return;
    }
    throw e;
  }
}

async function startCloudflared(argoArgs) {
  if (isExiting) return;
  try {
    await ensureCloudflaredLatest();
    fs.chmodSync(botPath, 0o775);

    log("[Argo] 检测到完整变量 (PORT+DOMAIN+AUTH)，启动固定隧道...");

    botStartedAt = Date.now();
    botProc = spawn(botPath, [...argoArgs], {
      env: Object.assign({}, GO_BASE_ENV, { GOMEMLIMIT: cloudflaredMemLimit }),
      stdio: ["ignore", "pipe", "pipe"], detached: true
    });

    const activeConnectionsMap = new Map();
    let rl = readline.createInterface({ input: botProc.stderr });

    const detachStream = () => {
      try {
        if (rl) {
          rl.removeListener("line", onLineHandler);
          rl.close();
          rl = null;
        }
        if (botProc && botProc.stderr) {
          botProc.stderr.removeAllListeners("data");
          botProc.stderr.resume();
        }
        activeConnectionsMap.clear();
      } catch (e) {}
    };

    const onLineHandler = (chunk) => {
      const cleanLine = chunk.replace(/\u001b\[[0-9;]*m/g, "");

      const connMatch = cleanLine.match(/connIndex=(\d+)/i) || cleanLine.match(/"connIndex":(\d+)/i);
      const locMatch = cleanLine.match(/(?:location|region)["=:\s]+([a-zA-Z0-9]{3,4})/i) ||
                       cleanLine.match(/Registered tunnel connection.*?\b([A-Z0-9]{3,4})\b/i);

      if (locMatch) {
        const rawCode = locMatch[1].toUpperCase();
        const iataCode = rawCode.replace(/[0-9]/g, "");
        const country = iataMap[iataCode] || iataCode;
        const connId = connMatch ? connMatch[1] : String(activeConnectionsMap.size);

        if (!activeConnectionsMap.has(connId)) {
          activeConnectionsMap.set(connId, rawCode);
          process.stdout.write(`[Cloudflare CDN] 已连接边缘节点：${rawCode}（${country}） | 协议：${ARGO_PROTOCOL.toLowerCase()}\n`);
        }
      }
    };

    rl.on("line", onLineHandler);
    setTimeout(detachStream, 60000);

    botProc.on("exit", (code, signal) => {
      if (isExiting) return;
      const backupPath = `${botPath}.bak`;
      if (!botRolledBack && code && Date.now() - botStartedAt < 15000 && fs.existsSync(backupPath)) {
        botRolledBack = true;
        try {
          fs.copyFileSync(backupPath, botPath);
          fs.chmodSync(botPath, 0o775);
          const backupVersion = fs.readFileSync(`${botVersionFilePath}.bak`, "utf-8").trim();
          fs.writeFileSync(botVersionFilePath, backupVersion, "utf-8");
          log(`[警告] cloudflared 新版启动后立即退出 (code: ${code})，已自动回退旧版 ${backupVersion}，3秒后重连...`);
        } catch (e) {
          log(`[警告] cloudflared 进程意外退出 (code: ${code}, signal: ${signal})，回退旧版失败: ${e.message}，3秒后自动重连...`);
        }
      } else {
        log(`[警告] cloudflared 进程意外退出 (code: ${code}, signal: ${signal})，3秒后自动重连...`);
      }
      setTimeout(() => startCloudflared(argoArgs), 3000);
    });

  } catch (err) {
    log(`[错误] cloudflared 启动失败: ${err.message}，5秒后重试...`);
    if (!isExiting) setTimeout(() => startCloudflared(argoArgs), 5000);
  }
}

async function main() {

  const domainTrim = ARGO_DOMAIN.trim();
  const authTrim = ARGO_AUTH.trim();

  const tuicPort = parsePort(TUIC_PORT, "TUIC_PORT");
  let xhttpH2Port = parsePort(XHTTP_H2_PORT, "XHTTP_H2_PORT");
  let xhttpH3Port = parsePort(XHTTP_H3_PORT, "XHTTP_H3_PORT");
  let naiveH2Port = parsePort(NAIVE_H2_PORT, "NAIVE_H2_PORT");
  let naiveH3Port = parsePort(NAIVE_H3_PORT, "NAIVE_H3_PORT");
  const argoPort = parsePort(ARGO_PORT, "ARGO_PORT");

  let enableTuic = Boolean(tuicPort);
  const enableArgoFixed = Boolean(
    argoPort &&
    domainTrim.length > 0 &&
    authTrim.length > 30
  );
  let enableXhttpDirect = Boolean(xhttpH2Port || xhttpH3Port);
  let enableNaive = Boolean(naiveH2Port || naiveH3Port);

  if (!enableTuic && !enableArgoFixed && !enableXhttpDirect && !enableNaive) {
    log("[退出] 缺失变量 TUIC_PORT / XHTTP_H2_PORT / XHTTP_H3_PORT / NAIVE_H2_PORT / NAIVE_H3_PORT + Argo 固定隧道 (PORT/DOMAIN/AUTH)。放弃所有部署。");
    process.exit(0);
  }

  const usedListeners = new Map();
  const claimListener = (port, protocol, label) => {
    if (!port) return null;
    const key = `${protocol}/${port}`;
    if (usedListeners.has(key)) {
      log(`[警告] ${label} 的 ${protocol.toUpperCase()} 端口 ${port} 与 ${usedListeners.get(key)} 冲突，已跳过 ${label}。`);
      return null;
    }
    usedListeners.set(key, label);
    return port;
  };

  naiveH2Port = claimListener(naiveH2Port, "tcp", "Naive-H2 直连");
  naiveH3Port = claimListener(naiveH3Port, "udp", "Naive-H3 直连");
  xhttpH2Port = claimListener(xhttpH2Port, "tcp", "xHTTP-H2 直连");
  xhttpH3Port = claimListener(xhttpH3Port, "udp", "xHTTP-H3 直连");
  if (enableTuic && !claimListener(tuicPort, "udp", "TUIC")) enableTuic = false;
  enableXhttpDirect = Boolean(xhttpH2Port || xhttpH3Port);
  enableNaive = Boolean(naiveH2Port || naiveH3Port);

  const fmtListener = (port, protocol) => port ? `${port}/${protocol}` : "off";
  log(`[变量] TUIC=${fmtListener(enableTuic ? tuicPort : null, "udp")} xHTTP-H2=${fmtListener(xhttpH2Port, "tcp")} xHTTP-H3=${fmtListener(xhttpH3Port, "udp")} Naive-H2=${fmtListener(naiveH2Port, "tcp")} Naive-H3=${fmtListener(naiveH3Port, "udp")} Argo=${enableArgoFixed ? `${argoPort}/tcp(回源)` : "off"}`);

  for (const coreName of ["singbox", "web", "bot"]) {
    try {
      execFileSync("pkill", ["-9", "-f", `${path.join(FILE_PATH, coreName)}( |$)`.replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === "(" || c === ")" || c === "|" || c === "$" ? c : `\\${c}`))], { stdio: "ignore" });
    } catch (e) {}
  }

  for (const key of usedListeners.keys()) {
    const [protocol, port] = key.split("/");
    try { execSync(`fuser -k -9 ${port}/${protocol}`, { stdio: "ignore" }); } catch (e) {}
  }

  const cfApiToken = cleanSecret(CF_API_TOKEN);
  const resolveDirectCert = async (label, domainRaw, service, selfSignedSni) => {
    const domain = normalizeDomain(domainRaw);
    if (domainRaw.trim() && !domain) {
      log(`[警告] ${label} 域名 "${domainRaw.trim()}" 格式无效，按自签证书版部署。`);
    }
    if (domain && cfApiToken) {
      try {
        const result = await ensureDomainCert(domain, cfApiToken, service);
        log(`[初始化] ${label} 使用域名证书版（域名 ${domain}）。`);
        return { certPath: result.certPath, keyPath: result.keyPath, sni: domain, host: domain, insecure: "0" };
      } catch (e) {
        log(`[错误] ${label} 域名证书申请失败: ${e.message}`);
        log(`[警告] ${label} 回退使用自签证书版部署。`);
      }
    } else {
      log(`[初始化] ${label} 域名/CF_API_TOKEN 未齐全，使用自签证书版（allowInsecure=1）。`);
    }
    generateCertificates(keyPath, certPath);
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      return { certPath, keyPath, sni: selfSignedSni, host: null, insecure: "1" };
    }
    log(`[错误] ${label} 自签证书生成失败（请确认环境有 openssl），已放弃部署 ${label}。`);
    return null;
  };

  let tuicCert = null;
  if (enableTuic) {
    tuicCert = await resolveDirectCert("TUIC", TUIC_DOMAIN, "singbox", "www.bing.com");
    if (!tuicCert) enableTuic = false;
  }

  let xhttpCert = null;
  if (enableXhttpDirect) {
    xhttpCert = await resolveDirectCert("xHTTP 直连", XHTTP_DOMAIN, "xray", "bing.com");
    if (!xhttpCert) enableXhttpDirect = false;
  }

  let naiveCert = null;
  let naiveDomain = "";
  if (enableNaive) {
    naiveDomain = normalizeDomain(NAIVE_DOMAIN);
    if (!naiveDomain || !cfApiToken) {
      log("[初始化] NaiveProxy 端口/NAIVE_DOMAIN/CF_API_TOKEN 未齐全（无自签模式），已放弃部署 Naive。");
      enableNaive = false;
    } else {
      try {
        const result = await ensureDomainCert(naiveDomain, cfApiToken, "singbox");
        naiveCert = { certPath: result.certPath, keyPath: result.keyPath };
      } catch (e) {
        log(`[错误] Naive 域名证书申请失败，已放弃部署 Naive（不影响其他节点）: ${e.message}`);
        enableNaive = false;
      }
    }
  }

  if (!enableTuic && !enableArgoFixed && !enableXhttpDirect && !enableNaive) {
    log("[退出] 所有协议均未满足部署条件，放弃所有部署。");
    process.exit(0);
  }

  let globalLinks = [];

  log(`[部署] TUIC=${enableTuic && tuicCert ? `${tuicPort}/udp(${tuicCert.insecure === "0" ? "域名证书" : "自签"})` : "off"} xHTTP-H2=${enableXhttpDirect && xhttpH2Port ? `${xhttpH2Port}/tcp` : "off"} xHTTP-H3=${enableXhttpDirect && xhttpH3Port ? `${xhttpH3Port}/udp` : "off"}${enableXhttpDirect && xhttpCert ? `(${xhttpCert.insecure === "0" ? "域名证书" : "自签"})` : ""} Naive-H2=${enableNaive && naiveH2Port ? `${naiveH2Port}/tcp` : "off"} Naive-H3=${enableNaive && naiveH3Port ? `${naiveH3Port}/udp` : "off"} Argo=${enableArgoFixed ? "on" : "off"}`);

  const singboxInbounds = [];

  if (enableTuic && tuicCert) {
    singboxInbounds.push({
      type: "tuic",
      tag: "tuic-in",
      listen: "::",
      listen_port: tuicPort,
      users: [{ uuid: UUID, password: TUIC_PASSWORD }],
      congestion_control: "bbr",
      tls: {
        enabled: true,
        server_name: tuicCert.sni,
        alpn: ["h3"],
        certificate_path: tuicCert.certPath,
        key_path: tuicCert.keyPath
      }
    });
    log(`[初始化] 已加载 Sing-box TUIC 直连入站，监听 UDP 端口: ${tuicPort}（SNI ${tuicCert.sni}）`);
  } else if (!enableTuic) {
    log("[初始化] TUIC 未部署（未填写 TUIC_PORT 或端口已被占用）。");
  }

  let naiveCredential = null;
  if (enableNaive && naiveCert) {
    naiveCredential = getNaiveCredential();
    if (naiveH2Port) {
      singboxInbounds.push({
        type: "naive",
        tag: "naive-h2-in",
        network: "tcp",
        listen: "::",
        listen_port: naiveH2Port,
        users: [{ username: naiveCredential.username, password: naiveCredential.password }],
        tls: {
          enabled: true,
          alpn: ["h2", "http/1.1"],
          certificate_path: naiveCert.certPath,
          key_path: naiveCert.keyPath
        }
      });
      log(`[初始化] 已加载 Sing-box Naive-H2 直连入站，监听 TCP 端口: ${naiveH2Port}（域名 ${naiveDomain}）`);
    }
    if (naiveH3Port) {
      singboxInbounds.push({
        type: "naive",
        tag: "naive-h3-in",
        network: "udp",
        listen: "::",
        listen_port: naiveH3Port,
        users: [{ username: naiveCredential.username, password: naiveCredential.password }],
        quic_congestion_control: "bbr",
        tls: {
          enabled: true,
          alpn: ["h3"],
          certificate_path: naiveCert.certPath,
          key_path: naiveCert.keyPath
        }
      });
      log(`[初始化] 已加载 Sing-box Naive-H3 直连入站，监听 UDP 端口: ${naiveH3Port}（域名 ${naiveDomain}）`);
    }
  }

  if (singboxInbounds.length > 0) {
    const singboxConfig = {
      log: { level: "panic" },
      dns: {
        servers: [
          {
            type: "local",
            tag: "local-sys-dns"
          }
        ],
        strategy: "prefer_ipv4",
        cache_capacity: lowMemoryMode ? 512 : 4096
      },
      inbounds: singboxInbounds,
      outbounds: [{ type: "direct", tag: "direct", udp_fragment: true }],
      route: {
        auto_detect_interface: true,
        default_domain_resolver: "local-sys-dns",
        final: "direct"
      }
    };

    fs.writeFileSync(singboxConfigPath, JSON.stringify(singboxConfig, null, 2));
    await startSingBox();
  }

  const xrayInbounds = [];

  if (enableXhttpDirect && xhttpCert) {
    const xhttpInbound = (tag, port, alpn, xhttpPath) => ({
      tag,
      listen: "::",
      port,
      protocol: "vless",
      settings: { clients: [{ id: UUID, flow: "" }], decryption: "none" },
      streamSettings: {
        network: "xhttp",
        security: "tls",
        xhttpSettings: { path: xhttpPath, mode: "auto", scMaxConcurrentStreams: lowMemoryMode ? 8 : 16, ...(lowMemoryMode ? { scMaxEachPostBytes: 524288, scMaxBufferedPosts: 16 } : {}) },
        tlsSettings: {
          alpn,
          certificates: [{ certificateFile: xhttpCert.certPath, keyFile: xhttpCert.keyPath }]
        }
      },
      sniffing: { enabled: !lowMemoryMode, destOverride: ["http", "tls", "quic"], metadataOnly: false }
    });

    if (xhttpH2Port) {
      xrayInbounds.push(xhttpInbound("xhttp-h2", xhttpH2Port, ["h2", "http/1.1"], XHTTP_H2_PATH));
      log(`[初始化] 已加载 Xray xHTTP-H2 直连入站，监听 TCP 端口: ${xhttpH2Port}（SNI ${xhttpCert.sni}）`);
    }
    if (xhttpH3Port) {
      xrayInbounds.push(xhttpInbound("xhttp-h3", xhttpH3Port, ["h3"], XHTTP_H3_PATH));
      log(`[初始化] 已加载 Xray xHTTP-H3 直连入站，监听 UDP 端口: ${xhttpH3Port}（SNI ${xhttpCert.sni}）`);
    }
  }

  if (enableArgoFixed) {
    xrayInbounds.push({
      port: argoPort,
      listen: "127.0.0.1",
      protocol: "vless",
      settings: { clients: [{ id: UUID }], decryption: "none" },
      streamSettings: {
        network: "xhttp",
        security: "none",
        xhttpSettings: { path: XHTTP_PATH, mode: "auto", scMaxConcurrentStreams: 16 }
      }
    });
    log(`[初始化] 已加载 Xray Argo xHTTP 回源入站，监听端口: ${argoPort}`);
  } else {
    log("[初始化] 缺失变量 (PORT/DOMAIN/AUTH)，已放弃部署 Argo 固定隧道。");
  }

  if (xrayInbounds.length > 0) {
    const xrayConfig = {
      log: { loglevel: "none" },
      inbounds: xrayInbounds,
      outbounds: [{ protocol: "freedom", tag: "direct" }]
    };

    fs.writeFileSync(xrayConfigPath, JSON.stringify(xrayConfig, null, 2));
    await startXray();
  }

  if (enableArgoFixed) {
    const argoArgs = [
      "tunnel",
      "--no-autoupdate",
      "--retries", "5",
      "--grace-period", "1s",
      "--protocol", ARGO_PROTOCOL.toLowerCase(),
      "--ha-connections", ARGO_CONNECTIONS,
      "run",
      "--token", authTrim
    ];

    await startCloudflared(argoArgs);
  }

  if (enableTuic && tuicCert) {
    const tuicHost = tuicCert.host || formatHostForLink(await getDirectHost());
    const directTuic = `tuic://${UUID}:${TUIC_PASSWORD}@${tuicHost}:${tuicPort}?sni=${tuicCert.sni}&alpn=h3&congestion_control=bbr&allowInsecure=${tuicCert.insecure}#TUIC_ESS`;
    globalLinks.push(directTuic);
  }

  if (enableXhttpDirect && xhttpCert) {
    const xhttpHost = xhttpCert.host || formatHostForLink(await getDirectHost());
    if (xhttpH2Port) {
      globalLinks.push(`vless://${UUID}@${xhttpHost}:${xhttpH2Port}?encryption=none&security=tls&sni=${xhttpCert.sni}&alpn=h2&fp=chrome&type=xhttp&mode=auto&path=${encodeURIComponent(XHTTP_H2_PATH)}&allowInsecure=${xhttpCert.insecure}#XHTTP-H2_ESS`);
    }
    if (xhttpH3Port) {
      globalLinks.push(`vless://${UUID}@${xhttpHost}:${xhttpH3Port}?encryption=none&security=tls&sni=${xhttpCert.sni}&alpn=h3&fp=chrome&type=xhttp&mode=auto&path=${encodeURIComponent(XHTTP_H3_PATH)}&allowInsecure=${xhttpCert.insecure}#XHTTP-H3_ESS`);
    }
  }

  if (enableNaive && naiveCert && naiveCredential) {
    const naiveUser = encodeURIComponent(naiveCredential.username);
    const naivePass = encodeURIComponent(naiveCredential.password);
    if (naiveH2Port) {
      globalLinks.push(`naive+https://${naiveUser}:${naivePass}@${naiveDomain}:${naiveH2Port}?security=tls&sni=${naiveDomain}#Naive-H2_ESS`);
    }
    if (naiveH3Port) {
      globalLinks.push(`naive+quic://${naiveUser}:${naivePass}@${naiveDomain}:${naiveH3Port}?congestion_control=bbr&security=tls&sni=${naiveDomain}#Naive-H3_ESS`);
    }
  }

  if (enableArgoFixed) {
    const argoLinkH2 = `vless://${UUID}@${CFIP}:${CFPORT}?encryption=none&security=tls&alpn=h2&sni=${domainTrim}&fp=chrome&type=xhttp&mode=auto&host=${domainTrim}&path=${encodeURIComponent(XHTTP_PATH)}#Argo-H2_ESS`;
    const argoLinkH3 = `vless://${UUID}@${CFIP}:${CFPORT}?encryption=none&security=tls&alpn=h3&sni=${domainTrim}&fp=chrome&type=xhttp&mode=auto&host=${domainTrim}&path=${encodeURIComponent(XHTTP_PATH)}#Argo-H3_ESS`;
    globalLinks.push(argoLinkH2);
    globalLinks.push(argoLinkH3);
  }

  if (globalLinks.length > 0) {
    log(`[链接] 共生成 ${globalLinks.length} 个节点: ${globalLinks.map((l) => decodeURIComponent(l.split("#")[1] || "")).join(", ")}`);
    const base64Sub = Buffer.from(globalLinks.join("\r\n")).toString("base64");
    const consoleFormatted = `====================== Base64 订阅/链接 ======================\n${base64Sub}\n==============================================================`;

    log(`\n${consoleFormatted}`);
    try {
      fs.writeFileSync(URL_FILE_PATH, consoleFormatted, "utf-8");
      log(`[链接] Base64 已写入: ${URL_FILE_PATH}`);
    } catch (e) {}
  }

  startCertRenewalTimer();
  deploymentDone = true;

  const cleanup = () => {
    isExiting = true;
    try { if (singboxProc) singboxProc.kill("SIGKILL"); } catch (e) {}
    try { if (webProc) webProc.kill("SIGKILL"); } catch (e) {}
    try { if (botProc) botProc.kill("SIGKILL"); } catch (e) {}
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
  process.stdin.resume();
}

main().catch((err) => { log(`[错误] ${err.message}`); process.exit(1); });
