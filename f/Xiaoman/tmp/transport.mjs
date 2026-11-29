// src/transport.ts
import { createHash } from "node:crypto";
import { createServer } from "node:http";
var Base = class {
  constructor(log) {
    this.log = log;
  }
  log;
  self = "";
  stopped = false;
  seq = 1;
  waiting = /* @__PURE__ */ new Map();
  handlers = /* @__PURE__ */ new Set();
  get selfId() {
    return this.self;
  }
  stop() {
    this.stopped = true;
    this.failAll("\u8FDE\u63A5\u5DF2\u5173\u95ED");
  }
  on(fn) {
    this.handlers.add(fn);
  }
  sendGroup(groupId, message) {
    return this.call("send_group_msg", { group_id: Number(groupId), message });
  }
  sendPrivate(userId, message) {
    return this.call("send_private_msg", { user_id: Number(userId), message });
  }
  /** 排一个等回执的坑：返回 echo 和等它的 promise */
  expect(action, timeoutMs) {
    const echo = this.seq++;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(echo);
        reject(new Error("\u7B49 " + action + " \u56DE\u6267\u8D85\u65F6"));
      }, timeoutMs);
      this.waiting.set(echo, { resolve, reject, timer });
    });
    return { echo, promise };
  }
  giveUp(echo, err) {
    const w = this.waiting.get(echo);
    if (!w) return;
    this.waiting.delete(echo);
    clearTimeout(w.timer);
    w.reject(err);
  }
  failAll(reason) {
    for (const [, w] of this.waiting) {
      clearTimeout(w.timer);
      w.reject(new Error(reason));
    }
    this.waiting.clear();
  }
  /** 收一条原始 JSON（WS 文本或 HTTP 事件体）：先认回执，再当事件往上抛 */
  feed(raw) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== "object") return;
    if (data.echo !== void 0 && data.echo !== null) {
      const echo = Number(data.echo);
      const w = this.waiting.get(echo);
      if (w) {
        this.waiting.delete(echo);
        clearTimeout(w.timer);
        if (data.status === "ok" || data.retcode === 0) w.resolve(data.data);
        else w.reject(new Error(String(data?.wording ?? data?.message ?? "OneBot \u8C03\u7528\u5931\u8D25")));
        return;
      }
    }
    if (data.self_id) this.self = String(data.self_id);
    for (const fn of this.handlers) {
      try {
        fn(data);
      } catch (err) {
        this.log("\u5904\u7406\u4E8B\u4EF6\u51FA\u9519\uFF1A" + err.message);
      }
    }
  }
};
var WsClient = class extends Base {
  constructor(url, token, log) {
    super(log);
    this.url = url;
    this.token = token;
  }
  url;
  token;
  kind = "ws-client";
  ws = null;
  retry = null;
  get connected() {
    return this.ws?.readyState === 1;
  }
  get detail() {
    return this.url;
  }
  start() {
    this.stopped = false;
    this.open();
  }
  stop() {
    super.stop();
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    try {
      this.ws?.close();
    } catch {
    }
    this.ws = null;
  }
  open() {
    if (this.stopped) return;
    let ws;
    try {
      ws = new WebSocket(this.token ? withToken(this.url, this.token) : this.url);
    } catch (err) {
      this.log("\u8FDE\u4E0D\u4E0A " + this.url + "\uFF1A" + err.message);
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.log("\u5DF2\u8FDE\u4E0A " + this.url);
    ws.onmessage = (event) => this.feed(String(event.data ?? ""));
    ws.onerror = () => this.log("\u8FDE\u63A5\u51FA\u9519\uFF08\u5BF9\u65B9\u6CA1\u5F00\uFF1F\u5730\u5740\u6216 token \u4E0D\u5BF9\uFF1F\uFF09");
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.stopped) this.scheduleRetry();
    };
  }
  scheduleRetry() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.open();
    }, 3e3);
  }
  call(action, params = {}, timeoutMs = 3e4) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new Error("\u8FD8\u6CA1\u8FDE\u4E0A QQ"));
    const { echo, promise } = this.expect(action, timeoutMs);
    try {
      ws.send(JSON.stringify({ action, params, echo }));
    } catch (err) {
      this.giveUp(echo, err);
    }
    return promise;
  }
};
var WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
function withToken(raw, token) {
  try {
    const u = new URL(raw);
    if (!u.searchParams.has("access_token")) u.searchParams.set("access_token", token);
    return u.toString();
  } catch {
    return raw;
  }
}
function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([128 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 128 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 128 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}
function readFrame(peer) {
  const b = peer.buf;
  if (b.length < 2) return null;
  const fin = (b[0] & 128) !== 0;
  const opcode = b[0] & 15;
  const masked = (b[1] & 128) !== 0;
  let len = b[1] & 127;
  let off = 2;
  if (len === 126) {
    if (b.length < 4) return null;
    len = b.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (b.length < 10) return null;
    len = Number(b.readBigUInt64BE(2));
    off = 10;
  }
  const maskLen = masked ? 4 : 0;
  if (b.length < off + maskLen + len) return null;
  const payload = Buffer.from(b.subarray(off + maskLen, off + maskLen + len));
  if (masked) {
    const mask = b.subarray(off, off + 4);
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
  }
  peer.buf = b.subarray(off + maskLen + len);
  return { fin, opcode, payload };
}
var WsServer = class extends Base {
  constructor(host, port, token, log) {
    super(log);
    this.host = host;
    this.port = port;
    this.token = token;
  }
  host;
  port;
  token;
  kind = "ws-server";
  server = null;
  peers = /* @__PURE__ */ new Map();
  get connected() {
    for (const p of this.peers.values()) if (!p.socket.destroyed) return true;
    return false;
  }
  get detail() {
    return "ws://" + this.host + ":" + this.port + "/" + (this.token ? "?access_token=***" : "");
  }
  start() {
    if (this.server) return;
    this.stopped = false;
    const srv = createServer((_req, res) => {
      res.writeHead(426, { "content-type": "text/plain; charset=utf-8" });
      res.end("\u8FD9\u91CC\u53EA\u6536 WebSocket");
    });
    srv.on("upgrade", (req, socket) => this.upgrade(req, socket));
    srv.on("error", (err) => this.log("\u76D1\u542C " + this.host + ":" + this.port + " \u5931\u8D25\uFF1A" + err.message));
    srv.listen(this.port, this.host, () => this.log("\u7B49 QQ \u8FDE\u8FDB\u6765\uFF1Aws://" + this.host + ":" + this.port + "/"));
    this.server = srv;
  }
  stop() {
    super.stop();
    for (const p of this.peers.values()) {
      try {
        p.socket.write(encodeFrame(8, Buffer.alloc(0)));
      } catch {
      }
      try {
        p.socket.destroy();
      } catch {
      }
    }
    this.peers.clear();
    const srv = this.server;
    this.server = null;
    if (srv) {
      try {
        srv.close();
      } catch {
      }
    }
  }
  authOk(req) {
    if (!this.token) return true;
    const h = String(req.headers["authorization"] ?? "");
    if (h === "Bearer " + this.token || h === "Token " + this.token) return true;
    try {
      const u = new URL(req.url ?? "/", "http://placeholder");
      return u.searchParams.get("access_token") === this.token;
    } catch {
      return false;
    }
  }
  upgrade(req, socket) {
    if (!this.authOk(req)) {
      try {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
      } catch {
      }
      this.log("\u6709\u4E2A\u8FDE\u63A5\u88AB\u62D2\uFF1Atoken \u4E0D\u5BF9");
      return;
    }
    const key = String(req.headers["sec-websocket-key"] ?? "");
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"
    );
    const peer = { socket, openedAt: Date.now(), lastEvent: 0, buf: Buffer.alloc(0), frag: [] };
    this.peers.set(socket, peer);
    socket.on("data", (chunk) => this.onData(peer, chunk));
    socket.on("error", () => {
    });
    socket.on("close", () => {
      this.peers.delete(socket);
      this.log("QQ \u90A3\u6761\u8FDE\u63A5\u65AD\u4E86");
    });
    this.log("QQ \u8FDE\u8FDB\u6765\u4E86\uFF08" + String(req.headers["x-self-id"] ?? "\u7B49\u7B2C\u4E00\u4E2A\u4E8B\u4EF6\u8BA4\u8D26\u53F7") + "\uFF09");
  }
  onData(peer, chunk) {
    peer.buf = Buffer.concat([peer.buf, chunk]);
    for (; ; ) {
      const frame = readFrame(peer);
      if (!frame) break;
      if (frame.opcode === 9) {
        try {
          peer.socket.write(encodeFrame(10, frame.payload));
        } catch {
        }
        continue;
      }
      if (frame.opcode === 8) {
        this.peers.delete(peer.socket);
        try {
          peer.socket.destroy();
        } catch {
        }
        return;
      }
      if (frame.opcode === 10) continue;
      if (frame.opcode === 1) peer.frag = [frame.payload];
      else if (frame.opcode === 0) peer.frag.push(frame.payload);
      else continue;
      if (!frame.fin) continue;
      const text = Buffer.concat(peer.frag).toString("utf8");
      peer.frag = [];
      peer.lastEvent = Date.now();
      this.feed(text);
    }
  }
  /** 回消息发给「最近说过话」的那条连接，没有就挑一条开着的 */
  active() {
    let best = null;
    for (const p of this.peers.values()) {
      if (p.socket.destroyed) continue;
      if (!best || p.lastEvent > best.lastEvent) best = p;
    }
    return best;
  }
  call(action, params = {}, timeoutMs = 3e4) {
    const peer = this.active();
    if (!peer) return Promise.reject(new Error("\u8FD8\u6CA1\u6709 QQ \u8FDE\u8FDB\u6765"));
    const { echo, promise } = this.expect(action, timeoutMs);
    try {
      peer.socket.write(encodeFrame(1, Buffer.from(JSON.stringify({ action, params, echo }))));
    } catch (err) {
      this.giveUp(echo, err);
    }
    return promise;
  }
};
var HttpReport = class extends Base {
  constructor(host, port, apiUrl, token, log) {
    super(log);
    this.host = host;
    this.port = port;
    this.apiUrl = apiUrl;
    this.token = token;
  }
  host;
  port;
  apiUrl;
  token;
  kind = "http";
  server = null;
  lastSeen = 0;
  get connected() {
    return Date.now() - this.lastSeen < 9e4;
  }
  get detail() {
    return "POST http://" + this.host + ":" + this.port + "/ \u2192 " + this.apiUrl;
  }
  start() {
    if (this.server) return;
    this.stopped = false;
    const srv = createServer((req, res) => {
      void this.handle(req, res);
    });
    srv.on("error", (err) => this.log("\u76D1\u542C " + this.host + ":" + this.port + " \u5931\u8D25\uFF1A" + err.message));
    srv.listen(this.port, this.host, () => this.log("\u7B49 QQ \u628A\u4E8B\u4EF6 POST \u8FC7\u6765\uFF1Ahttp://" + this.host + ":" + this.port + "/"));
    this.server = srv;
  }
  stop() {
    super.stop();
    const srv = this.server;
    this.server = null;
    if (srv) {
      try {
        srv.close();
      } catch {
      }
    }
  }
  async handle(req, res) {
    if (req.method !== "POST") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("ok");
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = chunk;
      size += buf.length;
      if (size > 4 * 1024 * 1024) {
        res.writeHead(413);
        res.end();
        return;
      }
      chunks.push(buf);
    }
    const selfId = String(req.headers["x-self-id"] ?? "");
    if (selfId) this.self = selfId;
    this.lastSeen = Date.now();
    this.feed(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(204);
    res.end();
  }
  async call(action, params = {}, timeoutMs = 3e4) {
    const url = this.apiUrl.replace(/\/+$/, "") + "/" + action;
    const headers = { "content-type": "application/json" };
    if (this.token) headers.authorization = "Bearer " + this.token;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(action + " \u56DE\u7684\u4E0D\u662F JSON\uFF1A" + text.slice(0, 120));
    }
    if (data?.retcode !== 0 && data?.status !== "ok") {
      throw new Error(String(data?.wording ?? data?.message ?? "OneBot \u8C03\u7528\u5931\u8D25"));
    }
    return data?.data ?? data;
  }
};
function createTransport(cfg, log) {
  if (cfg.mode === "ws-server") return new WsServer(cfg.listenHost, cfg.listenPort, cfg.token, log);
  if (cfg.mode === "http") return new HttpReport(cfg.listenHost, cfg.listenPort, cfg.apiUrl, cfg.token, log);
  return new WsClient(cfg.wsUrl, cfg.token, log);
}
export {
  HttpReport,
  WsClient,
  WsServer,
  createTransport
};
