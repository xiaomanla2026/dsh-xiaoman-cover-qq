/**
 * 在 QQ 里点歌：收到「唱晴天」→ 搜出几个版本让人选 → 选好再学 → 学完切成短语音发回。
 * QQ 这一层只管搬运；分离、换声、修音全在 dsh-xiaoman-sing 里，两边靠进程内服务通信。
 */
import { createTransport, type Transport } from './transport';
import { dataDir, load, type QqSettings } from './config';
import { plainText, parseCommand } from './commands';
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { spawn } from 'node:child_process';

/** 每次加载都往 dataDir/boot.log 写一行：插件到底有没有被 DSH 载进来，一眼就能看出来。 */
const bootDir = process.env.DSH_XIAOMAN_SING_QQ_HOME
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-xiaoman-sing-qq');
const bootFile = join(bootDir, 'boot.log');
function boot(msg: string): void {
  try {
    mkdirSync(bootDir, { recursive: true });
    appendFileSync(bootFile, new Date().toISOString() + ' ' + msg + '\n');
  } catch {
    /* 写不进去就算了，不影响点歌 */
  }
}

export const name = 'dsh-xiaoman-sing-qq';
/** 要一条自己的 HTTP 路由，让 QQ 到底在不在线能被浏览器直接看到 */
export const inject = ['connection'];

interface VideoHit { bvid?: string; title?: string; author?: string; duration?: number }
interface Job { id: string; title: string; state: string; reason?: string; progress?: number }
interface SongSummary { id: string; title: string; durationSec: number }

interface SingService {
  ready?: Promise<void>;
  search(query: string): Promise<VideoHit[] | null>;
  learn(req: Record<string, unknown>): Promise<Job>;
  jobs(): Promise<{ jobs: Job[]; missing: string | null }>;
  songs(): Promise<SongSummary[]>;
  songFile(id: string): Promise<string | null>;
}

interface Route {
  path: string;
  methods: string[];
  requestBody: 'buffered';
  fetch: (request: Request) => Response | Promise<Response>;
}

interface HostContext {
  effect(fn: () => () => void, label?: string): unknown;
  get(name: string): unknown;
  connection?: { fetch: { register(route: Route): () => void } };
}

/** 搜出多个版本后，在这个聊天里等对方回数字 */
interface Pending { hits: VideoHit[]; query: string; at: number }

/** 标题里至少要有歌名里连续两个字，才算搜到的是同一首 */
function similar(query: string, title: string): boolean {
  const q = query.replace(/\s/g, '');
  const t = title.replace(/\s/g, '');
  if (q.length < 2) return true;
  for (let i = 0; i + 2 <= q.length; i++) if (t.includes(q.slice(i, i + 2))) return true;
  return false;
}

const flat = (s: string) => s.replace(/\s/g, '').toLowerCase();
const AUDIO = /\.(flac|wav|mp3|m4a|ogg|aac|ape)$/i;

/** 在本地曲库里找这首歌的音源：文件名像歌名就算，最多往下翻两层专辑文件夹；找不到返回 null */
function localAudio(dirs: string[], want: string, depth = 0): string | null {
  const q = flat(want);
  if (!q || !dirs.length) return null;
  const found: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;                       // 目录不在就算了，点歌照常走 B 站
    }
    for (const name of names) {
      const p = join(dir, name);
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
      if (!AUDIO.test(name)) continue;
      const stem = flat(name.replace(/\.[^.]+$/, ''));
      if (stem === q || stem.includes(q) || q.includes(stem)) found.push(p);
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => basename(a).length - basename(b).length);   // 名字最短的最像纯歌名
  return found[0];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fileUri = (p: string) => 'file:///' + p.replace(/\\/g, '/');
const badName = /[\\/:*?"<>|]/g;

function fmt(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '?';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

const CN: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** '2' / '第2个' / '第二个' → 2；'0' / '算了' → 0；不是选择返回 null */
function pickIndex(text: string, count: number): number | null {
  const t = text.replace(/\s/g, '').replace(/[。.!！?？~～]/g, '');
  if (!t) return null;
  if (t === '0' || t === '算了' || t === '都不' || t === '都不要' || t === '取消') return 0;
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

export function apply(ctx: HostContext): void {
  const cfg: QqSettings = load();
  const busy = new Map<string, Promise<void>>();
  const cooling = new Map<string, number>();
  const pending = new Map<string, Pending>();
  const log = (s: string) => console.log('[dsh-xiaoman-sing-qq] ' + s);
  let bot: Transport | null = null;

  boot('apply: enable=' + cfg.enable + ' mode=' + cfg.mode + ' wsUrl=' + cfg.wsUrl + ' listen=' + cfg.listenHost + ':' + cfg.listenPort + ' WebSocket=' + typeof WebSocket + ' ffmpeg=' + (cfg.ffmpegPath || '(PATH)'));

  /**
   * QQ 通道的三档状态：ws 没连上 / ws 连上了但账号没登录 / 账号真在线。
   * 连上 ws 不等于能收消息——NapCat 在跑、QQ 账号掉线时 ws 照样通，光看连接会骗人，
   * 所以每次都要问 NapCat 一句「你是谁」（get_login_info），回得上来才算真在线。
   * 状态写进 <dataDir>/status.json，也能从 GET /api/dsh-xiaoman-sing-qq/status 直接看（token 不进响应）。
   */
  const state = {
    mode: '' as string,
    detail: '' as string,
    ws: false,
    online: false,
    selfId: '',
    nick: '',
    since: null as number | null,
    lastEvent: null as number | null,
    checkedAt: null as number | null,
    error: '',
    hint: '',
  };
  const statusFile = join(dataDir, 'status.json');

  function saveStatus(): void {
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(statusFile, JSON.stringify({ ...state, enable: cfg.enable, wsUrl: cfg.wsUrl }, null, 2) + '\n', 'utf8');
    } catch {
      /* 写不进去也不影响点歌 */
    }
  }

  function hintOf(): string {
    if (!cfg.enable) return '设置里关着（enable=false），不连 QQ';
    if (!state.ws) {
      if (cfg.mode === 'ws-server') return '还没有 QQ 连进来：让对方填 ws://' + cfg.listenHost + ':' + cfg.listenPort + '/ 并带上同一个 token';
      if (cfg.mode === 'http') return '还没收到 QQ 的事件：让对方把上报地址填 http://' + cfg.listenHost + ':' + cfg.listenPort + '/';
      return '连不上 QQ：对方没开，或者 wsUrl / token 不对';
    }
    if (!state.online) return 'NapCat 在跑、ws 也连着，但账号没登录——要重新扫码（NapCat 的 cache/qrcode.png）';
    return '';
  }

  /** 状态变了才写 boot.log，免得刷屏；status.json 每次都写，随时能看最新 */
  function mark(patch: Record<string, unknown>): void {
    const before = state.ws + '|' + state.online;
    Object.assign(state, patch);
    state.hint = hintOf();
    saveStatus();
    if (before !== state.ws + '|' + state.online) {
      boot('status: ws=' + state.ws + ' online=' + state.online
        + (state.selfId ? ' self=' + state.selfId : '')
        + (state.error ? ' err=' + state.error.slice(0, 120) : ''));
    }
  }

  /** 问 NapCat「你是谁」：回得上来才是真在线，超时或报错就是账号没登录 */
  async function probe(): Promise<void> {
    if (!bot || !bot.connected) {
      if (state.ws || state.online) mark({ ws: false, online: false, since: null });
      return;
    }
    if (!state.ws) mark({ ws: true, since: Date.now() });
    try {
      // get_login_info 在账号掉线时仍会把上次登录的账号吐出来（NapCat 的缓存），光靠它必然假阳性；
      // 真在线与否只有 get_status.online 说了算。
      const st = await bot.call('get_status', {}, 8000);
      if (st?.online !== true) {
        mark({ online: false, checkedAt: Date.now(), error: '账号未登录（get_status.online=false），要扫码', selfId: bot.selfId || state.selfId });
        return;
      }
      const info = await bot.call('get_login_info', {}, 8000);
      mark({
        online: true,
        selfId: String(info?.user_id ?? bot.selfId ?? state.selfId),
        nick: String(info?.nickname ?? state.nick ?? ''),
        checkedAt: Date.now(),
        error: '',
      });
    } catch (err) {
      mark({ online: false, checkedAt: Date.now(), error: (err as Error).message, selfId: bot.selfId || state.selfId });
    }
  }

  /** QQ 里问「状态」时回的一句话 */
  function statusText(): string {
    if (!state.ws) return state.hint || '连不上 QQ';
    if (!state.online) return 'NapCat 连着，但账号没登录：' + (state.error || '要在 NapCat 重新扫码');
    const since = state.since ? '，已连 ' + Math.max(1, Math.round((Date.now() - state.since) / 60000)) + ' 分钟' : '';
    const last = state.lastEvent ? '，最近一次收到消息 ' + Math.max(0, Math.round((Date.now() - state.lastEvent) / 60000)) + ' 分钟前' : '';
    return '在线：' + (state.nick || '未知') + '（' + state.selfId + '）' + since + last + (state.mode ? '，接法 ' + state.mode : '');
  }

  const sing = (): SingService | null => {
    try {
      return (ctx.get('dsh-xiaoman-sing') as SingService) ?? null;
    } catch {
      return null;
    }
  };

  async function send(ev: any, message: unknown[]): Promise<void> {
    if (!bot) return;
    if (ev.message_type === 'group') await bot.sendGroup(String(ev.group_id), message);
    else await bot.sendPrivate(String(ev.user_id), message);
  }

  function atSeg(ev: any): unknown[] {
    return cfg.atSender && ev.message_type === 'group'
      ? [{ type: 'at', data: { qq: String(ev.user_id) } }]
      : [];
  }

  async function say(ev: any, text: string): Promise<void> {
    try {
      await send(ev, [...atSeg(ev), { type: 'text', data: { text: ' ' + text } }]);
    } catch (err) {
      log('回复失败：' + (err as Error).message);
    }
  }

  async function sendFile(ev: any, file: string, title: string): Promise<void> {
    const seg = { type: 'file', data: { file: fileUri(file), name: String(title).replace(badName, '_').slice(0, 40) + '.mp3' } };
    try {
      await send(ev, [...atSeg(ev), seg]);
    } catch (err) {
      log('发文件失败：' + (err as Error).message);
      await say(ev, '唱好了，但发不出去：' + (err as Error).message);
    }
  }

  async function sendRecord(ev: any, file: string, withAt: boolean): Promise<void> {
    const seg = { type: 'record', data: { file: fileUri(file) } };
    await send(ev, [...(withAt ? atSeg(ev) : []), seg]);
  }

  function run(cmd: string, args: string[], timeoutMs = 180_000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const p = spawn(cmd, args, { windowsHide: true });
      let err = '';
      p.stderr?.on('data', (d) => {
        err += String(d);
        if (err.length > 8000) err = err.slice(-8000);
      });
      const timer = setTimeout(() => {
        try { p.kill(); } catch { /* 已经退了 */ }
        reject(new Error('ffmpeg 超时'));
      }, timeoutMs);
      p.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error('ffmpeg 退出码 ' + code + '：' + err.slice(-300)));
      });
    });
  }

  /** 按 maxRecordSec 切成若干 mp3，返回每段的绝对路径 */
  async function splitAudio(file: string, dir: string, sec: number): Promise<string[]> {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 没有就算了 */ }
    mkdirSync(dir, { recursive: true });
    const out = join(dir, 'part%03d.mp3');
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', file,
      '-f', 'segment', '-segment_time', String(Math.max(10, Math.floor(sec))),
      '-reset_timestamps', '1', '-c:a', 'libmp3lame', '-b:a', '96k', '-ar', '44100', '-ac', '2', out,
    ];
    await run(cfg.ffmpegPath || 'ffmpeg', args);
    return readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.mp3'))
      .sort()
      .map((f) => join(dir, f));
  }

  async function sendSong(ev: any, file: string, id: string, durationSec: number, title: string): Promise<void> {
    if (cfg.sendAs === 'file') {
      await sendFile(ev, file, title);
      return;
    }
    const maySplit = cfg.sendAs === 'record' || cfg.splitRecord;
    if (maySplit && durationSec > cfg.maxRecordSec) {
      const dir = join(dataDir, 'tmp', 'split-' + id.replace(/[^a-zA-Z0-9_-]/g, '_'));
      let parts: string[] = [];
      try {
        parts = await splitAudio(file, dir, cfg.maxRecordSec);
      } catch (err) {
        log('切片失败：' + (err as Error).message);
      }
      if (parts.length >= 2 && parts.length <= cfg.maxParts) {
        await say(ev, '这首 ' + fmt(durationSec) + '，切成 ' + parts.length + ' 段语音发你');
        for (let i = 0; i < parts.length; i++) {
          try {
            await sendRecord(ev, parts[i], i === 0);
          } catch (err) {
            log('第 ' + (i + 1) + ' 段发不出去：' + (err as Error).message);
            break;
          }
          await sleep(700);
        }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉也没事 */ }
        return;
      }
      if (parts.length > cfg.maxParts) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* 同上 */ }
        await say(ev, '这首歌要切 ' + parts.length + ' 段，太碎了，直接发整首文件');
      }
    }
    if (durationSec > cfg.maxRecordSec) {
      await sendFile(ev, file, title);
      return;
    }
    try {
      await sendRecord(ev, file, true);
    } catch (err) {
      log('发语音失败，改发文件：' + (err as Error).message);
      await sendFile(ev, file, title);
    }
  }

  async function waitJob(svc: SingService, id: string, timeoutMs: number): Promise<Job | null> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(5000);
      try {
        const out = await svc.jobs();
        const job = out.jobs.find((j) => String(j.id) === String(id));
        if (!job) return null;
        if (job.state === 'done' || job.state === 'failed') return job;
      } catch {
        /* 查不到就再等一会儿 */
      }
    }
    return null;
  }

  async function searchAndAsk(ev: any, chat: string, q: string): Promise<void> {
    const last = cooling.get(q) ?? 0;
    if (Date.now() - last < cfg.cooldownMin * 60_000) {
      await say(ev, '《' + q + '》刚唱过，等会儿再点');
      return;
    }
    const svc = sing();
    if (!svc) {
      await say(ev, '唱歌插件没在跑，先在 DSH 里打开「小满的歌」');
      return;
    }
    // 1) 已经会唱的直接放，不用再学一遍
    const want = flat(q);
    const known = (await svc.songs().catch(() => [] as SongSummary[])).find((s) => {
      const t = flat(s.title);
      return !!t && !!want && (t === want || t.includes(want) || want.includes(t));
    });
    if (known) {
      const file = await svc.songFile(String(known.id));
      if (file) {
        await say(ev, '这首我会，直接唱《' + known.title + '》');
        await sendSong(ev, file, String(known.id), Number(known.durationSec ?? 0), known.title);
        cooling.set(q, Date.now());
        return;
      }
    }
    // 2) 本地无损库 / 成品优先：音质比 B 站好，也省一次搜
    const local = localAudio(cfg.localDirs, q);
    if (local) {
      await learnFrom(ev, q, { file: local, title: q }, q + '（本地音源）',
        '本地有音源：' + basename(local) + '，用它学');
      return;
    }
    let hits: VideoHit[] | null;
    try {
      hits = await svc.search(q);
    } catch (err) {
      await say(ev, '搜歌出错了：' + (err as Error).message);
      return;
    }
    const all = hits ?? [];
    const good = all.filter((h) => h.bvid && similar(q, String(h.title ?? '')));
    if (!good.length) {
      const first = all[0];
      await say(ev, first
        ? '没搜到《' + q + '》的靠谱版本，最像的是《' + String(first.title ?? '') + '》。要这首就回「唱 ' + String(first.title ?? q) + '」'
        : '没搜到《' + q + '》，换个名字试试');
      return;
    }
    if (good.length === 1) {
      await learnAndSend(ev, q, good[0]);
      return;
    }
    const list = good.slice(0, Math.min(cfg.candidateCount, good.length));
    pending.set(chat, { hits: list, query: q, at: Date.now() });
    const lines = ['《' + q + '》找到 ' + list.length + ' 个版本，回数字选一个：'];
    list.forEach((h, i) => {
      const dur = Number(h.duration ?? 0);
      lines.push((i + 1) + '. ' + String(h.title ?? '') + '（' + String(h.author ?? '') + (dur ? ' · ' + fmt(dur) : '') + '）');
    });
    lines.push('0. 都不学');
    await say(ev, lines.join('\n'));
    log('列出 ' + list.length + ' 个版本等选择：' + q);
  }

  async function learnAndSend(ev: any, q: string, hit: VideoHit): Promise<void> {
    const title = String(hit.title ?? q);
    await learnFrom(ev, q, { bvid: hit.bvid, title, artist: hit.author ?? '' }, title,
      '好，学这个：《' + title + '》，大概三分钟');
  }

  /** bvid 和本地文件共用这一条路：开始学、等、发回来 */
  async function learnFrom(ev: any, q: string, req: Record<string, unknown>, label: string, note: string): Promise<void> {
    const svc = sing();
    if (!svc) {
      await say(ev, '唱歌插件没在跑，先在 DSH 里打开「小满的歌」');
      return;
    }
    await say(ev, note);
    let job: Job;
    try {
      job = await svc.learn({ ...req, autoplay: false });
    } catch (err) {
      await say(ev, '开始学歌失败：' + (err as Error).message);
      return;
    }
    const done = await waitJob(svc, String(job.id), 20 * 60_000);
    if (!done) {
      await say(ev, '学歌超时了，可能卡在某一步，去看一眼学歌设置');
      return;
    }
    if (done.state === 'failed') {
      await say(ev, '这首没学成：' + (done.reason ?? '原因不明'));
      return;
    }
    const file = await svc.songFile(String(done.id));
    if (!file) {
      await say(ev, '学完了但找不到音频文件');
      return;
    }
    const songs = await svc.songs().catch(() => [] as SongSummary[]);
    const song = songs.find((s) => String(s.id) === String(done.id));
    await sendSong(ev, file, String(done.id), Number(song?.durationSec ?? 0), String(done.title ?? label));
    cooling.set(q, Date.now());
  }

  function queue(chat: string, fn: () => Promise<void>): void {
    const task = fn()
      .catch((err) => log('点歌出错：' + (err as Error).message))
      .finally(() => busy.delete(chat));
    busy.set(chat, task);
  }

  async function onEvent(ev: any): Promise<void> {
    if (ev?.post_type !== 'message') return;
    const group = ev.message_type === 'group' ? String(ev.group_id ?? '') : '';
    const user = String(ev.user_id ?? '');
    if (!user || user === '0') return;
    if (group) {
      if (cfg.allowGroups.length && !cfg.allowGroups.includes(group)) return;
    } else if (!cfg.allowPrivate) {
      return;
    }
    if (bot?.selfId && user === bot.selfId) return;

    const text = plainText(ev.message);
    const chat = group || 'p:' + user;
    // 私聊问「唱歌状态」就把链路摊开：接法 + 账号 + 最近收消息的时间（群里不答，免得刷屏）
    // 只认这种明确问法：普通聊天里的「在吗」「状态」留给聊天插件，免得两边都回
    if (!group && /^(唱歌状态|唱歌在线|点歌状态|点歌在线|\/sing状态|\/sing在线|\/singstatus)$/i.test(text.trim().replace(/[\s。.!！?？~～]/g, ''))) {
      await say(ev, statusText());
      return;
    }
    if (busy.has(chat)) {
      await say(ev, '还有一首在学，等它唱完');
      return;
    }

    const pick = pending.get(chat);
    if (pick && Date.now() - pick.at < cfg.pickTimeoutMin * 60_000) {
      const n = pickIndex(text, pick.hits.length);
      if (n !== null) {
        pending.delete(chat);
        if (n === 0) {
          await say(ev, '好，这次不学了');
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

  function start(): void {
    bot?.stop();
    bot = null;
    if (!cfg.enable) {
      log('设置里关着（enable=false），不连 QQ');
      return;
    }
    if (cfg.mode === 'ws-client' && typeof WebSocket !== 'function') {
      const why = '这个 Node 里没有全局 WebSocket，连不上对方的 WS（需要 Node 22 以上）';
      log(why);
      boot('start failed: ' + why);
      return;
    }
    const b = createTransport(cfg, log);
    mark({ mode: b.kind, detail: b.detail, ws: false, online: false, since: null });
    b.on((ev) => {
      state.lastEvent = Date.now();
      void onEvent(ev);
    });
    b.start();
    bot = b;
    boot('start: mode=' + cfg.mode + ' ' + b.detail);
  }

  ctx.effect(() => {
    start();
    return () => {
      bot?.stop();
      bot = null;
    };
  }, 'dsh-xiaoman-sing-qq');

  // 每隔半分钟问一次 NapCat 账号还在不在：掉线时 ws 不会断，只有主动问才知道
  ctx.effect(() => {
    const first = setTimeout(() => { void probe(); }, 1500);
    const timer = setInterval(() => { void probe(); }, 30_000);
    saveStatus();
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, 'dsh-xiaoman-sing-qq: keep the qq status fresh');

  // 浏览器打开 http://127.0.0.1:<dsh>/api/dsh-xiaoman-sing-qq/status 就能看
  ctx.effect(() => {
    const conn = ctx.connection;
    if (!conn) return () => {};
    return conn.fetch.register({
      path: '/api/dsh-xiaoman-sing-qq/status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => new Response(
        JSON.stringify({ ...state, enable: cfg.enable, wsUrl: cfg.wsUrl, at: new Date().toISOString() }, null, 2),
        { headers: { 'content-type': 'application/json; charset=utf-8' } },
      ),
    });
  }, 'dsh-xiaoman-sing-qq: GET /status');

  log('加载好了，QQ 通道 mode=' + cfg.mode + ' → ' + (cfg.mode === 'ws-server' ? 'ws://' + cfg.listenHost + ':' + cfg.listenPort + '/' : cfg.mode === 'http' ? 'http://' + cfg.listenHost + ':' + cfg.listenPort + '/' : cfg.wsUrl));
}
