// src/onebot.ts
var OneBot = class {
  constructor(url, token, log) {
    this.url = url;
    this.token = token;
    this.log = log;
  }
  url;
  token;
  log;
  ws = null;
  seq = 1;
  pending = /* @__PURE__ */ new Map();
  handlers = /* @__PURE__ */ new Set();
  stopped = false;
  retry = null;
  self = "";
  /** 登录的机器人账号（收到第一个事件后才知道） */
  get selfId() {
    return this.self;
  }
  get connected() {
    return this.ws?.readyState === 1;
  }
  on(fn) {
    this.handlers.add(fn);
  }
  start() {
    this.stopped = false;
    this.open();
  }
  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    for (const [, w] of this.pending) {
      clearTimeout(w.timer);
      w.reject(new Error("\u8FDE\u63A5\u5DF2\u5173\u95ED"));
    }
    this.pending.clear();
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
      ws = this.token ? new WebSocket(this.url, { headers: { authorization: "Bearer " + this.token } }) : new WebSocket(this.url);
    } catch (err) {
      this.log("\u8FDE\u4E0D\u4E0A " + this.url + "\uFF1A" + err.message);
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.log("\u5DF2\u8FDE\u4E0A " + this.url);
    ws.onmessage = (event) => this.dispatch(String(event.data ?? ""));
    ws.onerror = () => this.log("\u8FDE\u63A5\u51FA\u9519\uFF08NapCat \u6CA1\u5F00\uFF1F\u5730\u5740\u6216 token \u4E0D\u5BF9\uFF1F\uFF09");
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
  dispatch(raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (data?.echo !== void 0 && data?.echo !== null) {
      const id = Number(data.echo);
      const w = this.pending.get(id);
      if (!w) return;
      this.pending.delete(id);
      clearTimeout(w.timer);
      if (data.status === "ok" || data.retcode === 0) w.resolve(data.data);
      else w.reject(new Error(String(data?.wording ?? data?.message ?? "OneBot \u8C03\u7528\u5931\u8D25")));
      return;
    }
    if (data?.self_id) this.self = String(data.self_id);
    for (const fn of this.handlers) {
      try {
        fn(data);
      } catch (err) {
        this.log("\u5904\u7406\u4E8B\u4EF6\u51FA\u9519\uFF1A" + err.message);
      }
    }
  }
  /** 调一个 OneBot 动作，等它的回执 */
  call(action, params = {}, timeoutMs = 3e4) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error("\u8FD8\u6CA1\u8FDE\u4E0A QQ"));
    const echo = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error("\u7B49 " + action + " \u56DE\u6267\u8D85\u65F6"));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ action, params, echo }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(err);
      }
    });
  }
  sendGroup(groupId, message) {
    return this.call("send_group_msg", { group_id: Number(groupId), message });
  }
  sendPrivate(userId, message) {
    return this.call("send_private_msg", { user_id: Number(userId), message });
  }
};

// src/config.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var DEFAULTS = {
  enable: true,
  wsUrl: "ws://127.0.0.1:12551",
  token: "",
  prefixes: ["\u5531", "\u70B9\u6B4C", "\u7FFB\u5531"],
  allowGroups: [],
  allowPrivate: true,
  sendAs: "auto",
  maxRecordSec: 55,
  cooldownMin: 30,
  atSender: true
};
var dataDir = process.env.DSH_XIAOMAN_SING_QQ_HOME ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "dsh-xiaoman-sing-qq");
var settingsFile = join(dataDir, "settings.json");
var str = (v, d) => typeof v === "string" && v.trim() ? v.trim() : d;
var bool = (v, d) => typeof v === "boolean" ? v : d;
var num = (v, d, min, max) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
var list = (v, d) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : d;
function normalize(raw) {
  return {
    enable: bool(raw?.enable, DEFAULTS.enable),
    wsUrl: str(raw?.wsUrl, DEFAULTS.wsUrl),
    token: typeof raw?.token === "string" ? raw.token.trim() : DEFAULTS.token,
    prefixes: list(raw?.prefixes, DEFAULTS.prefixes).map((p) => p.slice(0, 8)),
    allowGroups: list(raw?.allowGroups, DEFAULTS.allowGroups),
    allowPrivate: bool(raw?.allowPrivate, DEFAULTS.allowPrivate),
    sendAs: raw?.sendAs === "record" || raw?.sendAs === "file" ? raw.sendAs : DEFAULTS.sendAs,
    maxRecordSec: num(raw?.maxRecordSec, DEFAULTS.maxRecordSec, 5, 60),
    cooldownMin: num(raw?.cooldownMin, DEFAULTS.cooldownMin, 0, 1440),
    atSender: bool(raw?.atSender, DEFAULTS.atSender)
  };
}
function load() {
  try {
    return normalize(JSON.parse(readFileSync(settingsFile, "utf8")));
  } catch {
    return { ...DEFAULTS, prefixes: [...DEFAULTS.prefixes], allowGroups: [] };
  }
}

// src/commands.ts
function plainText(message) {
  if (typeof message === "string") return message.trim();
  if (!Array.isArray(message)) return "";
  return message.filter((seg) => seg?.type === "text").map((seg) => String(seg?.data?.text ?? "")).join("").trim();
}
var LEAD = /^(?:帮我|给我|我想听|想听|我要听|要听|点一首|点一个|点个|点|来一首|来一个|来|听听|听|翻唱|唱|一首|首|一曲|曲|一个|个|一下|下|的|，|,|:|：|\s)+/;
var TAIL = /[\s\u3000，,。.!！?？~～…、:：;；_)）」』”"'\]]+$/;
var TAIL_WORD = /(?:吧|呀|啊|嘛|呢|哦|噢|喔|哈|啦|呗|咯|咧|哟|哒|呐|嘞)+$/;
var WRAP = /^[《「『“"'\[]+|[》」』”"'\]]+$/g;
function stripTail(raw) {
  let out = raw;
  for (let i = 0; i < 5; i++) {
    const before = out;
    out = out.replace(TAIL_WORD, "").replace(TAIL, "").trim();
    if (out === before) break;
  }
  return out;
}
function cleanName(raw, prefixes) {
  let t = raw.replace(/\u3000/g, " ").trim();
  if (t.startsWith("/")) t = t.slice(1).trim();
  for (const p of prefixes) {
    if (p && t.startsWith(p)) {
      t = t.slice(p.length);
      break;
    }
  }
  t = stripTail(t).replace(LEAD, "");
  t = stripTail(t).replace(WRAP, "");
  return t.replace(/\s+/g, " ").trim();
}
function parseCommand(text, prefixes) {
  const t = text.replace(/\u3000/g, " ").trim();
  if (!t) return null;
  const body = t.startsWith("/") ? t.slice(1).trim() : t;
  if (!prefixes.some((p) => p && body.startsWith(p))) return null;
  const name2 = cleanName(body, prefixes);
  if (name2.length >= 2 && name2.length <= 60) return name2;
  return null;
}

// src/index.ts
import { appendFileSync, mkdirSync as mkdirSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";
var bootDir = process.env.DSH_XIAOMAN_SING_QQ_HOME ?? join2(process.env.DSH_HOME ?? join2(homedir2(), ".dsh"), "dsh-xiaoman-sing-qq");
var bootFile = join2(bootDir, "boot.log");
function boot(msg) {
  try {
    mkdirSync2(bootDir, { recursive: true });
    appendFileSync(bootFile, (/* @__PURE__ */ new Date()).toISOString() + " " + msg + "\n");
  } catch {
  }
}
var name = "dsh-xiaoman-sing-qq";
function similar(query, title) {
  const q = query.replace(/\s/g, "");
  const t = title.replace(/\s/g, "");
  if (q.length < 2) return true;
  for (let i = 0; i + 2 <= q.length; i++) if (t.includes(q.slice(i, i + 2))) return true;
  return false;
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var fileUri = (p) => "file:///" + p.replace(/\\/g, "/");
var badName = /[\\/:*?"<>|]/g;
function apply(ctx) {
  const cfg = load();
  const busy = /* @__PURE__ */ new Map();
  const cooling = /* @__PURE__ */ new Map();
  const log = (s) => console.log("[dsh-xiaoman-sing-qq] " + s);
  let bot = null;
  boot("apply: enable=" + cfg.enable + " wsUrl=" + cfg.wsUrl + " WebSocket=" + typeof WebSocket);
  const sing = () => {
    try {
      return ctx.get("dsh-xiaoman-sing") ?? null;
    } catch {
      return null;
    }
  };
  async function send(ev, message) {
    if (!bot) return;
    if (ev.message_type === "group") await bot.sendGroup(String(ev.group_id), message);
    else await bot.sendPrivate(String(ev.user_id), message);
  }
  async function say(ev, text) {
    const at = cfg.atSender && ev.message_type === "group" ? [{ type: "at", data: { qq: String(ev.user_id) } }] : [];
    try {
      await send(ev, [...at, { type: "text", data: { text: " " + text } }]);
    } catch (err) {
      log("\u56DE\u590D\u5931\u8D25\uFF1A" + err.message);
    }
  }
  async function sendSong(ev, file, durationSec, title) {
    const mode = cfg.sendAs === "auto" ? durationSec > cfg.maxRecordSec ? "file" : "record" : cfg.sendAs;
    const seg = mode === "record" ? { type: "record", data: { file: fileUri(file) } } : { type: "file", data: { file: fileUri(file), name: String(title).replace(badName, "_").slice(0, 40) + ".mp3" } };
    const at = cfg.atSender && ev.message_type === "group" ? [{ type: "at", data: { qq: String(ev.user_id) } }] : [];
    try {
      await send(ev, [...at, seg]);
    } catch (err) {
      log("\u53D1\u97F3\u9891\u5931\u8D25\uFF1A" + err.message);
      await say(ev, "\u5531\u597D\u4E86\uFF0C\u4F46\u53D1\u4E0D\u51FA\u53BB\uFF1A" + err.message);
    }
  }
  async function waitJob(svc, id, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(5e3);
      try {
        const out = await svc.jobs();
        const job = out.jobs.find((j) => String(j.id) === id);
        if (job && (job.state === "done" || job.state === "failed")) return job;
      } catch (err) {
        log("\u67E5\u8FDB\u5EA6\u51FA\u9519\uFF1A" + err.message);
      }
    }
    return null;
  }
  async function handle(ev, q) {
    const svc = sing();
    if (!svc) {
      await say(ev, "\u5531\u6B4C\u63D2\u4EF6\u6CA1\u5728\u8DD1\uFF0C\u5148\u628A dsh-xiaoman-sing \u88C5\u4E0A");
      return;
    }
    await (svc.ready ?? Promise.resolve());
    const last = cooling.get(q) ?? 0;
    if (Date.now() - last < cfg.cooldownMin * 6e4) {
      await say(ev, "\u300A" + q + "\u300B\u521A\u5531\u8FC7\uFF0C\u7B49\u4F1A\u513F\u518D\u70B9");
      return;
    }
    await say(ev, "\u6536\u5230\u300A" + q + "\u300B\uFF0C\u6211\u53BB\u5B66\uFF0C\u5927\u6982\u4E09\u5206\u949F");
    let hits;
    try {
      hits = await svc.search(q);
    } catch (err) {
      await say(ev, "\u641C\u6B4C\u51FA\u9519\u4E86\uFF1A" + err.message);
      return;
    }
    if (!hits || !hits.length) {
      await say(ev, "\u6CA1\u641C\u5230\u300A" + q + "\u300B\uFF0C\u6362\u4E2A\u540D\u5B57\u8BD5\u8BD5");
      return;
    }
    const hit = hits[0];
    const title = String(hit.title ?? q);
    if (!similar(q, title)) {
      await say(ev, "\u6CA1\u641C\u5230\u300A" + q + "\u300B\u7684\u9760\u8C31\u7248\u672C\uFF0C\u6700\u50CF\u7684\u662F\u300A" + title + "\u300B\u3002\u8981\u8FD9\u9996\u5C31\u56DE\u300C\u5531 " + title + "\u300D");
      return;
    }
    let job;
    try {
      job = await svc.learn({ bvid: hit.bvid, title, artist: hit.author ?? "", autoplay: false });
    } catch (err) {
      await say(ev, "\u5F00\u59CB\u5B66\u6B4C\u5931\u8D25\uFF1A" + err.message);
      return;
    }
    const done = await waitJob(svc, String(job.id), 15 * 6e4);
    if (!done) {
      await say(ev, "\u5B66\u6B4C\u8D85\u65F6\u4E86\uFF0C\u53EF\u80FD\u5361\u5728\u67D0\u4E00\u6B65\uFF0C\u53BB\u770B\u4E00\u773C\u5B66\u6B4C\u8BBE\u7F6E");
      return;
    }
    if (done.state === "failed") {
      await say(ev, "\u8FD9\u9996\u6CA1\u5B66\u6210\uFF1A" + (done.reason ?? "\u539F\u56E0\u4E0D\u660E"));
      return;
    }
    const file = await svc.songFile(String(done.id));
    if (!file) {
      await say(ev, "\u5B66\u5B8C\u4E86\u4F46\u627E\u4E0D\u5230\u97F3\u9891\u6587\u4EF6");
      return;
    }
    const songs = await svc.songs().catch(() => []);
    const song = songs.find((s) => String(s.id) === String(done.id));
    await sendSong(ev, file, song?.durationSec ?? 0, String(done.title ?? title));
    cooling.set(q, Date.now());
  }
  async function onEvent(ev) {
    if (ev?.post_type !== "message") return;
    const group = ev.message_type === "group" ? String(ev.group_id ?? "") : "";
    const user = String(ev.user_id ?? "");
    if (!user || user === "0") return;
    if (group) {
      if (cfg.allowGroups.length && !cfg.allowGroups.includes(group)) return;
    } else if (!cfg.allowPrivate) {
      return;
    }
    if (bot?.selfId && user === bot.selfId) return;
    const q = parseCommand(plainText(ev.message), cfg.prefixes);
    if (!q) return;
    const chat = group || "p:" + user;
    if (busy.has(chat)) {
      await say(ev, "\u8FD8\u6709\u4E00\u9996\u5728\u5B66\uFF0C\u7B49\u5B83\u5531\u5B8C");
      return;
    }
    const task = handle(ev, q).catch((err) => log("\u70B9\u6B4C\u51FA\u9519\uFF1A" + err.message)).finally(() => busy.delete(chat));
    busy.set(chat, task);
    await task;
  }
  function start() {
    bot?.stop();
    bot = null;
    if (!cfg.enable) {
      log("\u8BBE\u7F6E\u91CC\u5173\u7740\uFF08enable=false\uFF09\uFF0C\u4E0D\u8FDE QQ");
      return;
    }
    if (typeof WebSocket !== "function") {
      const why = "\u8FD9\u4E2A Node \u91CC\u6CA1\u6709\u5168\u5C40 WebSocket\uFF0C\u8FDE\u4E0D\u4E0A NapCat\uFF08\u9700\u8981 Node 22 \u4EE5\u4E0A\uFF09";
      log(why);
      boot("start failed: " + why);
      return;
    }
    boot("start: \u8FDE " + cfg.wsUrl);
    const b = new OneBot(cfg.wsUrl, cfg.token, log);
    b.on((ev) => {
      void onEvent(ev);
    });
    b.start();
    bot = b;
  }
  ctx.effect(() => {
    start();
    return () => {
      bot?.stop();
      bot = null;
    };
  }, "dsh-xiaoman-sing-qq");
  log("\u52A0\u8F7D\u597D\u4E86\uFF0CQQ \u901A\u9053 " + cfg.wsUrl);
}
export {
  apply,
  name
};
//# sourceMappingURL=index.js.map
