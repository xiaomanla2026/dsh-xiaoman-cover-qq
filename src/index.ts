/**
 * 在 QQ 里点歌：收到「唱晴天」→ 调 dsh-xiaoman-sing 搜歌、学歌 → 学完把音频发回群。
 * QQ 这一层只管搬运；分离、换声、修音全在 dsh-xiaoman-sing 里，两边靠进程内服务通信。
 */
import { OneBot } from './onebot';
import { load, type QqSettings } from './config';
import { plainText, parseCommand } from './commands';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

interface HostContext {
  effect(fn: () => () => void, label?: string): unknown;
  get(name: string): unknown;
}

/** 标题里至少要有歌名里连续两个字，才算搜到的是同一首 */
function similar(query: string, title: string): boolean {
  const q = query.replace(/\s/g, '');
  const t = title.replace(/\s/g, '');
  if (q.length < 2) return true;
  for (let i = 0; i + 2 <= q.length; i++) if (t.includes(q.slice(i, i + 2))) return true;
  return false;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fileUri = (p: string) => 'file:///' + p.replace(/\\/g, '/');
const badName = /[\\/:*?"<>|]/g;

export function apply(ctx: HostContext): void {
  const cfg: QqSettings = load();
  const busy = new Map<string, Promise<void>>();
  const cooling = new Map<string, number>();
  const log = (s: string) => console.log('[dsh-xiaoman-sing-qq] ' + s);
  let bot: OneBot | null = null;

  boot('apply: enable=' + cfg.enable + ' wsUrl=' + cfg.wsUrl + ' WebSocket=' + typeof WebSocket);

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

  async function say(ev: any, text: string): Promise<void> {
    const at = cfg.atSender && ev.message_type === 'group'
      ? [{ type: 'at', data: { qq: String(ev.user_id) } }]
      : [];
    try {
      await send(ev, [...at, { type: 'text', data: { text: ' ' + text } }]);
    } catch (err) {
      log('回复失败：' + (err as Error).message);
    }
  }

  async function sendSong(ev: any, file: string, durationSec: number, title: string): Promise<void> {
    const mode = cfg.sendAs === 'auto' ? (durationSec > cfg.maxRecordSec ? 'file' : 'record') : cfg.sendAs;
    const seg = mode === 'record'
      ? { type: 'record', data: { file: fileUri(file) } }
      : { type: 'file', data: { file: fileUri(file), name: String(title).replace(badName, '_').slice(0, 40) + '.mp3' } };
    const at = cfg.atSender && ev.message_type === 'group'
      ? [{ type: 'at', data: { qq: String(ev.user_id) } }]
      : [];
    try {
      await send(ev, [...at, seg]);
    } catch (err) {
      log('发音频失败：' + (err as Error).message);
      await say(ev, '唱好了，但发不出去：' + (err as Error).message);
    }
  }

  async function waitJob(svc: SingService, id: string, timeoutMs: number): Promise<Job | null> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(5000);
      try {
        const out = await svc.jobs();
        const job = out.jobs.find((j) => String(j.id) === id);
        if (job && (job.state === 'done' || job.state === 'failed')) return job;
      } catch (err) {
        log('查进度出错：' + (err as Error).message);
      }
    }
    return null;
  }

  async function handle(ev: any, q: string): Promise<void> {
    const svc = sing();
    if (!svc) {
      await say(ev, '唱歌插件没在跑，先把 dsh-xiaoman-sing 装上');
      return;
    }
    await (svc.ready ?? Promise.resolve());
    const last = cooling.get(q) ?? 0;
    if (Date.now() - last < cfg.cooldownMin * 60_000) {
      await say(ev, '《' + q + '》刚唱过，等会儿再点');
      return;
    }

    await say(ev, '收到《' + q + '》，我去学，大概三分钟');
    let hits: VideoHit[] | null;
    try {
      hits = await svc.search(q);
    } catch (err) {
      await say(ev, '搜歌出错了：' + (err as Error).message);
      return;
    }
    if (!hits || !hits.length) {
      await say(ev, '没搜到《' + q + '》，换个名字试试');
      return;
    }

    const hit = hits[0];
    const title = String(hit.title ?? q);
    if (!similar(q, title)) {
      await say(ev, '没搜到《' + q + '》的靠谱版本，最像的是《' + title + '》。要这首就回「唱 ' + title + '」');
      return;
    }
    let job: Job;
    try {
      job = await svc.learn({ bvid: hit.bvid, title, artist: hit.author ?? '', autoplay: false });
    } catch (err) {
      await say(ev, '开始学歌失败：' + (err as Error).message);
      return;
    }

    const done = await waitJob(svc, String(job.id), 15 * 60_000);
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
    await sendSong(ev, file, song?.durationSec ?? 0, String(done.title ?? title));
    cooling.set(q, Date.now());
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

    const q = parseCommand(plainText(ev.message), cfg.prefixes);
    if (!q) return;

    const chat = group || 'p:' + user;
    if (busy.has(chat)) {
      await say(ev, '还有一首在学，等它唱完');
      return;
    }
    const task = handle(ev, q)
      .catch((err) => log('点歌出错：' + (err as Error).message))
      .finally(() => busy.delete(chat));
    busy.set(chat, task);
    await task;
  }

  function start(): void {
    bot?.stop();
    bot = null;
    if (!cfg.enable) {
      log('设置里关着（enable=false），不连 QQ');
      return;
    }
    if (typeof WebSocket !== 'function') {
      const why = '这个 Node 里没有全局 WebSocket，连不上 NapCat（需要 Node 22 以上）';
      log(why);
      boot('start failed: ' + why);
      return;
    }
    boot('start: 连 ' + cfg.wsUrl);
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
  }, 'dsh-xiaoman-sing-qq');

  log('加载好了，QQ 通道 ' + cfg.wsUrl);
}
