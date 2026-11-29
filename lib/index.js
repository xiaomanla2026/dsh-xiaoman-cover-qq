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
  maxRecordSec: 50,
  splitRecord: true,
  maxParts: 12,
  candidateCount: 4,
  pickTimeoutMin: 10,
  cooldownMin: 30,
  atSender: true,
  ffmpegPath: "",
  localDirs: []
};
var dataDir = process.env.DSH_XIAOMAN_SING_QQ_HOME ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "dsh-xiaoman-sing-qq");
var settingsFile = join(dataDir, "settings.json");
var str = (v, d) => typeof v === "string" && v.trim() ? v.trim() : d;
var bool = (v, d) => typeof v === "boolean" ? v : d;
var num = (v, d, min, max) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
};
var list = (v, d) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : d;
function normalize(raw) {
  const sendAs = raw?.sendAs;
  return {
    enable: bool(raw?.enable, DEFAULTS.enable),
    wsUrl: str(raw?.wsUrl, DEFAULTS.wsUrl),
    token: typeof raw?.token === "string" ? raw.token.trim() : DEFAULTS.token,
    prefixes: list(raw?.prefixes, DEFAULTS.prefixes).map((p) => p.slice(0, 8)),
    allowGroups: list(raw?.allowGroups, DEFAULTS.allowGroups),
    allowPrivate: bool(raw?.allowPrivate, DEFAULTS.allowPrivate),
    sendAs: sendAs === "record" || sendAs === "file" ? sendAs : DEFAULTS.sendAs,
    maxRecordSec: num(raw?.maxRecordSec, DEFAULTS.maxRecordSec, 10, 59),
    splitRecord: bool(raw?.splitRecord, DEFAULTS.splitRecord),
    maxParts: num(raw?.maxParts, DEFAULTS.maxParts, 2, 30),
    candidateCount: num(raw?.candidateCount, DEFAULTS.candidateCount, 2, 8),
    pickTimeoutMin: num(raw?.pickTimeoutMin, DEFAULTS.pickTimeoutMin, 1, 60),
    cooldownMin: num(raw?.cooldownMin, DEFAULTS.cooldownMin, 0, 720),
    atSender: bool(raw?.atSender, DEFAULTS.atSender),
    ffmpegPath: typeof raw?.ffmpegPath === "string" ? raw.ffmpegPath.trim() : DEFAULTS.ffmpegPath,
    localDirs: list(raw?.localDirs, DEFAULTS.localDirs)
  };
}
function load() {
  try {
    return normalize(JSON.parse(readFileSync(settingsFile, "utf8")));
  } catch {
    return { ...DEFAULTS };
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
import { appendFileSync, mkdirSync as mkdirSync2, readdirSync, rmSync, statSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { basename, join as join2 } from "node:path";
import { spawn } from "node:child_process";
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
var inject = ["connection"];
function similar(query, title) {
  const q = query.replace(/\s/g, "");
  const t = title.replace(/\s/g, "");
  if (q.length < 2) return true;
  for (let i = 0; i + 2 <= q.length; i++) if (t.includes(q.slice(i, i + 2))) return true;
  return false;
}
var flat = (s) => s.replace(/\s/g, "").toLowerCase();
var AUDIO = /\.(flac|wav|mp3|m4a|ogg|aac|ape)$/i;
function localAudio(dirs, want, depth = 0) {
  const q = flat(want);
  if (!q || !dirs.length) return null;
  const found = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name2 of names) {
      const p = join2(dir, name2);
      let isDir = false;
      try {
        isDir = statSync(p).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (depth < 2) {
          const sub = localAudio([p], want, depth + 1);
          if (sub) found.push(sub);
        }
        continue;
      }
      if (!AUDIO.test(name2)) continue;
      const stem = flat(name2.replace(/\.[^.]+$/, ""));
      if (stem === q || stem.includes(q) || q.includes(stem)) found.push(p);
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => basename(a).length - basename(b).length);
  return found[0];
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var fileUri = (p) => "file:///" + p.replace(/\\/g, "/");
var badName = /[\\/:*?"<>|]/g;
function fmt(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "?";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m + ":" + String(s).padStart(2, "0");
}
var CN = { \u4E00: 1, \u4E8C: 2, \u4E09: 3, \u56DB: 4, \u4E94: 5, \u516D: 6, \u4E03: 7, \u516B: 8, \u4E5D: 9, \u5341: 10 };
function pickIndex(text, count) {
  const t = text.replace(/\s/g, "").replace(/[。.!！?？~～]/g, "");
  if (!t) return null;
  if (t === "0" || t === "\u7B97\u4E86" || t === "\u90FD\u4E0D" || t === "\u90FD\u4E0D\u8981" || t === "\u53D6\u6D88") return 0;
  const m = /^(?:第)?([0-9]+)(?:个|首|条)?$/.exec(t);
  if (m) {
    const n = Number(m[1]);
    return n >= 0 && n <= count ? n : null;
  }
  const m2 = /^(?:第)?([一二三四五六七八九十])(?:个|首|条)?$/.exec(t);
  if (m2) {
    const n = CN[m2[1]];
    return n >= 1 && n <= count ? n : null;
  }
  return null;
}
function apply(ctx) {
  const cfg = load();
  const busy = /* @__PURE__ */ new Map();
  const cooling = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const log = (s) => console.log("[dsh-xiaoman-sing-qq] " + s);
  let bot = null;
  boot("apply: enable=" + cfg.enable + " wsUrl=" + cfg.wsUrl + " WebSocket=" + typeof WebSocket + " ffmpeg=" + (cfg.ffmpegPath || "(PATH)"));
  const state = {
    ws: false,
    online: false,
    selfId: "",
    nick: "",
    since: null,
    lastEvent: null,
    checkedAt: null,
    error: "",
    hint: ""
  };
  const statusFile = join2(dataDir, "status.json");
  function saveStatus() {
    try {
      mkdirSync2(dataDir, { recursive: true });
      writeFileSync2(statusFile, JSON.stringify({ ...state, enable: cfg.enable, wsUrl: cfg.wsUrl }, null, 2) + "\n", "utf8");
    } catch {
    }
  }
  function hintOf() {
    if (!cfg.enable) return "\u8BBE\u7F6E\u91CC\u5173\u7740\uFF08enable=false\uFF09\uFF0C\u4E0D\u8FDE QQ";
    if (!state.ws) return "\u8FDE\u4E0D\u4E0A QQ\uFF1ANapCat \u6CA1\u5F00\uFF0C\u6216\u8005 wsUrl / token \u4E0D\u5BF9";
    if (!state.online) return "NapCat \u5728\u8DD1\u3001ws \u4E5F\u8FDE\u7740\uFF0C\u4F46\u8D26\u53F7\u6CA1\u767B\u5F55\u2014\u2014\u8981\u91CD\u65B0\u626B\u7801\uFF08NapCat \u7684 cache/qrcode.png\uFF09";
    return "";
  }
  function mark(patch) {
    const before = state.ws + "|" + state.online;
    Object.assign(state, patch);
    state.hint = hintOf();
    saveStatus();
    if (before !== state.ws + "|" + state.online) {
      boot("status: ws=" + state.ws + " online=" + state.online + (state.selfId ? " self=" + state.selfId : "") + (state.error ? " err=" + state.error.slice(0, 120) : ""));
    }
  }
  async function probe() {
    if (!bot || !bot.connected) {
      if (state.ws || state.online) mark({ ws: false, online: false, since: null });
      return;
    }
    if (!state.ws) mark({ ws: true, since: Date.now() });
    try {
      const st = await bot.call("get_status", {}, 8e3);
      if (st?.online !== true) {
        mark({ online: false, checkedAt: Date.now(), error: "\u8D26\u53F7\u672A\u767B\u5F55\uFF08get_status.online=false\uFF09\uFF0C\u8981\u626B\u7801", selfId: bot.selfId || state.selfId });
        return;
      }
      const info = await bot.call("get_login_info", {}, 8e3);
      mark({
        online: true,
        selfId: String(info?.user_id ?? bot.selfId ?? state.selfId),
        nick: String(info?.nickname ?? state.nick ?? ""),
        checkedAt: Date.now(),
        error: ""
      });
    } catch (err) {
      mark({ online: false, checkedAt: Date.now(), error: err.message, selfId: bot.selfId || state.selfId });
    }
  }
  function statusText() {
    if (!state.ws) return state.hint || "\u8FDE\u4E0D\u4E0A QQ";
    if (!state.online) return "NapCat \u8FDE\u7740\uFF0C\u4F46\u8D26\u53F7\u6CA1\u767B\u5F55\uFF1A" + (state.error || "\u8981\u5728 NapCat \u91CD\u65B0\u626B\u7801");
    const since = state.since ? "\uFF0C\u5DF2\u8FDE " + Math.max(1, Math.round((Date.now() - state.since) / 6e4)) + " \u5206\u949F" : "";
    const last = state.lastEvent ? "\uFF0C\u6700\u8FD1\u4E00\u6B21\u6536\u5230\u6D88\u606F " + Math.max(0, Math.round((Date.now() - state.lastEvent) / 6e4)) + " \u5206\u949F\u524D" : "";
    return "\u5728\u7EBF\uFF1A" + (state.nick || "\u672A\u77E5") + "\uFF08" + state.selfId + "\uFF09" + since + last;
  }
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
  function atSeg(ev) {
    return cfg.atSender && ev.message_type === "group" ? [{ type: "at", data: { qq: String(ev.user_id) } }] : [];
  }
  async function say(ev, text) {
    try {
      await send(ev, [...atSeg(ev), { type: "text", data: { text: " " + text } }]);
    } catch (err) {
      log("\u56DE\u590D\u5931\u8D25\uFF1A" + err.message);
    }
  }
  async function sendFile(ev, file, title) {
    const seg = { type: "file", data: { file: fileUri(file), name: String(title).replace(badName, "_").slice(0, 40) + ".mp3" } };
    try {
      await send(ev, [...atSeg(ev), seg]);
    } catch (err) {
      log("\u53D1\u6587\u4EF6\u5931\u8D25\uFF1A" + err.message);
      await say(ev, "\u5531\u597D\u4E86\uFF0C\u4F46\u53D1\u4E0D\u51FA\u53BB\uFF1A" + err.message);
    }
  }
  async function sendRecord(ev, file, withAt) {
    const seg = { type: "record", data: { file: fileUri(file) } };
    await send(ev, [...withAt ? atSeg(ev) : [], seg]);
  }
  function run(cmd, args, timeoutMs = 18e4) {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { windowsHide: true });
      let err = "";
      p.stderr?.on("data", (d) => {
        err += String(d);
        if (err.length > 8e3) err = err.slice(-8e3);
      });
      const timer = setTimeout(() => {
        try {
          p.kill();
        } catch {
        }
        reject(new Error("ffmpeg \u8D85\u65F6"));
      }, timeoutMs);
      p.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on("exit", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error("ffmpeg \u9000\u51FA\u7801 " + code + "\uFF1A" + err.slice(-300)));
      });
    });
  }
  async function splitAudio(file, dir, sec) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
    }
    mkdirSync2(dir, { recursive: true });
    const out = join2(dir, "part%03d.mp3");
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      file,
      "-f",
      "segment",
      "-segment_time",
      String(Math.max(10, Math.floor(sec))),
      "-reset_timestamps",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "96k",
      "-ar",
      "44100",
      "-ac",
      "2",
      out
    ];
    await run(cfg.ffmpegPath || "ffmpeg", args);
    return readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".mp3")).sort().map((f) => join2(dir, f));
  }
  async function sendSong(ev, file, id, durationSec, title) {
    if (cfg.sendAs === "file") {
      await sendFile(ev, file, title);
      return;
    }
    const maySplit = cfg.sendAs === "record" || cfg.splitRecord;
    if (maySplit && durationSec > cfg.maxRecordSec) {
      const dir = join2(dataDir, "tmp", "split-" + id.replace(/[^a-zA-Z0-9_-]/g, "_"));
      let parts = [];
      try {
        parts = await splitAudio(file, dir, cfg.maxRecordSec);
      } catch (err) {
        log("\u5207\u7247\u5931\u8D25\uFF1A" + err.message);
      }
      if (parts.length >= 2 && parts.length <= cfg.maxParts) {
        await say(ev, "\u8FD9\u9996 " + fmt(durationSec) + "\uFF0C\u5207\u6210 " + parts.length + " \u6BB5\u8BED\u97F3\u53D1\u4F60");
        for (let i = 0; i < parts.length; i++) {
          try {
            await sendRecord(ev, parts[i], i === 0);
          } catch (err) {
            log("\u7B2C " + (i + 1) + " \u6BB5\u53D1\u4E0D\u51FA\u53BB\uFF1A" + err.message);
            break;
          }
          await sleep(700);
        }
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
        }
        return;
      }
      if (parts.length > cfg.maxParts) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
        }
        await say(ev, "\u8FD9\u9996\u6B4C\u8981\u5207 " + parts.length + " \u6BB5\uFF0C\u592A\u788E\u4E86\uFF0C\u76F4\u63A5\u53D1\u6574\u9996\u6587\u4EF6");
      }
    }
    if (durationSec > cfg.maxRecordSec) {
      await sendFile(ev, file, title);
      return;
    }
    try {
      await sendRecord(ev, file, true);
    } catch (err) {
      log("\u53D1\u8BED\u97F3\u5931\u8D25\uFF0C\u6539\u53D1\u6587\u4EF6\uFF1A" + err.message);
      await sendFile(ev, file, title);
    }
  }
  async function waitJob(svc, id, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(5e3);
      try {
        const out = await svc.jobs();
        const job = out.jobs.find((j) => String(j.id) === String(id));
        if (!job) return null;
        if (job.state === "done" || job.state === "failed") return job;
      } catch {
      }
    }
    return null;
  }
  async function searchAndAsk(ev, chat, q) {
    const last = cooling.get(q) ?? 0;
    if (Date.now() - last < cfg.cooldownMin * 6e4) {
      await say(ev, "\u300A" + q + "\u300B\u521A\u5531\u8FC7\uFF0C\u7B49\u4F1A\u513F\u518D\u70B9");
      return;
    }
    const svc = sing();
    if (!svc) {
      await say(ev, "\u5531\u6B4C\u63D2\u4EF6\u6CA1\u5728\u8DD1\uFF0C\u5148\u5728 DSH \u91CC\u6253\u5F00\u300C\u5C0F\u6EE1\u7684\u6B4C\u300D");
      return;
    }
    const want = flat(q);
    const known = (await svc.songs().catch(() => [])).find((s) => {
      const t = flat(s.title);
      return !!t && !!want && (t === want || t.includes(want) || want.includes(t));
    });
    if (known) {
      const file = await svc.songFile(String(known.id));
      if (file) {
        await say(ev, "\u8FD9\u9996\u6211\u4F1A\uFF0C\u76F4\u63A5\u5531\u300A" + known.title + "\u300B");
        await sendSong(ev, file, String(known.id), Number(known.durationSec ?? 0), known.title);
        cooling.set(q, Date.now());
        return;
      }
    }
    const local = localAudio(cfg.localDirs, q);
    if (local) {
      await learnFrom(
        ev,
        q,
        { file: local, title: q },
        q + "\uFF08\u672C\u5730\u97F3\u6E90\uFF09",
        "\u672C\u5730\u6709\u97F3\u6E90\uFF1A" + basename(local) + "\uFF0C\u7528\u5B83\u5B66"
      );
      return;
    }
    let hits;
    try {
      hits = await svc.search(q);
    } catch (err) {
      await say(ev, "\u641C\u6B4C\u51FA\u9519\u4E86\uFF1A" + err.message);
      return;
    }
    const all = hits ?? [];
    const good = all.filter((h) => h.bvid && similar(q, String(h.title ?? "")));
    if (!good.length) {
      const first = all[0];
      await say(ev, first ? "\u6CA1\u641C\u5230\u300A" + q + "\u300B\u7684\u9760\u8C31\u7248\u672C\uFF0C\u6700\u50CF\u7684\u662F\u300A" + String(first.title ?? "") + "\u300B\u3002\u8981\u8FD9\u9996\u5C31\u56DE\u300C\u5531 " + String(first.title ?? q) + "\u300D" : "\u6CA1\u641C\u5230\u300A" + q + "\u300B\uFF0C\u6362\u4E2A\u540D\u5B57\u8BD5\u8BD5");
      return;
    }
    if (good.length === 1) {
      await learnAndSend(ev, q, good[0]);
      return;
    }
    const list2 = good.slice(0, Math.min(cfg.candidateCount, good.length));
    pending.set(chat, { hits: list2, query: q, at: Date.now() });
    const lines = ["\u300A" + q + "\u300B\u627E\u5230 " + list2.length + " \u4E2A\u7248\u672C\uFF0C\u56DE\u6570\u5B57\u9009\u4E00\u4E2A\uFF1A"];
    list2.forEach((h, i) => {
      const dur = Number(h.duration ?? 0);
      lines.push(i + 1 + ". " + String(h.title ?? "") + "\uFF08" + String(h.author ?? "") + (dur ? " \xB7 " + fmt(dur) : "") + "\uFF09");
    });
    lines.push("0. \u90FD\u4E0D\u5B66");
    await say(ev, lines.join("\n"));
    log("\u5217\u51FA " + list2.length + " \u4E2A\u7248\u672C\u7B49\u9009\u62E9\uFF1A" + q);
  }
  async function learnAndSend(ev, q, hit) {
    const title = String(hit.title ?? q);
    await learnFrom(
      ev,
      q,
      { bvid: hit.bvid, title, artist: hit.author ?? "" },
      title,
      "\u597D\uFF0C\u5B66\u8FD9\u4E2A\uFF1A\u300A" + title + "\u300B\uFF0C\u5927\u6982\u4E09\u5206\u949F"
    );
  }
  async function learnFrom(ev, q, req, label, note) {
    const svc = sing();
    if (!svc) {
      await say(ev, "\u5531\u6B4C\u63D2\u4EF6\u6CA1\u5728\u8DD1\uFF0C\u5148\u5728 DSH \u91CC\u6253\u5F00\u300C\u5C0F\u6EE1\u7684\u6B4C\u300D");
      return;
    }
    await say(ev, note);
    let job;
    try {
      job = await svc.learn({ ...req, autoplay: false });
    } catch (err) {
      await say(ev, "\u5F00\u59CB\u5B66\u6B4C\u5931\u8D25\uFF1A" + err.message);
      return;
    }
    const done = await waitJob(svc, String(job.id), 20 * 6e4);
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
    await sendSong(ev, file, String(done.id), Number(song?.durationSec ?? 0), String(done.title ?? label));
    cooling.set(q, Date.now());
  }
  function queue(chat, fn) {
    const task = fn().catch((err) => log("\u70B9\u6B4C\u51FA\u9519\uFF1A" + err.message)).finally(() => busy.delete(chat));
    busy.set(chat, task);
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
    const text = plainText(ev.message);
    const chat = group || "p:" + user;
    if (!group && /^(状态|在线|在线吗|在吗|qq状态|qq在线)$/i.test(text.trim().replace(/[\s。.!！?？~～]/g, ""))) {
      await say(ev, statusText());
      return;
    }
    if (busy.has(chat)) {
      await say(ev, "\u8FD8\u6709\u4E00\u9996\u5728\u5B66\uFF0C\u7B49\u5B83\u5531\u5B8C");
      return;
    }
    const pick = pending.get(chat);
    if (pick && Date.now() - pick.at < cfg.pickTimeoutMin * 6e4) {
      const n = pickIndex(text, pick.hits.length);
      if (n !== null) {
        pending.delete(chat);
        if (n === 0) {
          await say(ev, "\u597D\uFF0C\u8FD9\u6B21\u4E0D\u5B66\u4E86");
          return;
        }
        queue(chat, () => learnAndSend(ev, pick.query, pick.hits[n - 1]));
        return;
      }
    }
    if (pick) pending.delete(chat);
    const q = parseCommand(text, cfg.prefixes);
    if (!q) return;
    queue(chat, () => searchAndAsk(ev, chat, q));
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
      state.lastEvent = Date.now();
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
  ctx.effect(() => {
    const first = setTimeout(() => {
      void probe();
    }, 1500);
    const timer = setInterval(() => {
      void probe();
    }, 3e4);
    saveStatus();
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, "dsh-xiaoman-sing-qq: keep the qq status fresh");
  ctx.effect(() => {
    const conn = ctx.connection;
    if (!conn) return () => {
    };
    return conn.fetch.register({
      path: "/api/dsh-xiaoman-sing-qq/status",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: () => new Response(
        JSON.stringify({ ...state, enable: cfg.enable, wsUrl: cfg.wsUrl, at: (/* @__PURE__ */ new Date()).toISOString() }, null, 2),
        { headers: { "content-type": "application/json; charset=utf-8" } }
      )
    });
  }, "dsh-xiaoman-sing-qq: GET /status");
  log("\u52A0\u8F7D\u597D\u4E86\uFF0CQQ \u901A\u9053 " + cfg.wsUrl);
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
