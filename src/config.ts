/**
 * 插件设置：存在 <DSH_HOME>/dsh-xiaoman-sing-qq/settings.json。
 * 这一版没有网页设置页，改这个 json 后重启 DSH 生效（README 里有示例）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface QqSettings {
  /** 关掉就不连 QQ */
  enable: boolean;
  /** OneBot 11 的 WebSocket 地址（NapCat 的 ws 服务），不是 DSH 的网址 */
  wsUrl: string;
  /** NapCat 里配的 access token；没配就留空 */
  token: string;
  /** 指令前缀，命中任意一个就当成点歌 */
  prefixes: string[];
  /** 只在这些群里响应；空 = 所有群 */
  allowGroups: string[];
  /** 私聊也能点 */
  allowPrivate: boolean;
  /** auto = 短的发语音、长的发文件；record = 都发语音；file = 都发文件 */
  sendAs: 'auto' | 'record' | 'file';
  /** 语音最长多少秒，超过就发文件（QQ 语音上限大约 60 秒） */
  maxRecordSec: number;
  /** 同一首歌的冷却分钟，防止一群人连着点同一首 */
  cooldownMin: number;
  /** 回复时 @ 点歌的人 */
  atSender: boolean;
}

export const DEFAULTS: QqSettings = {
  enable: true,
  wsUrl: 'ws://127.0.0.1:12551',
  token: '',
  prefixes: ['唱', '点歌', '翻唱'],
  allowGroups: [],
  allowPrivate: true,
  sendAs: 'auto',
  maxRecordSec: 55,
  cooldownMin: 30,
  atSender: true,
};

export const dataDir =
  process.env.DSH_XIAOMAN_SING_QQ_HOME ??
  join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-xiaoman-sing-qq');
export const settingsFile = join(dataDir, 'settings.json');

const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const num = (v: unknown, d: number, min: number, max: number) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const list = (v: unknown, d: string[]) =>
  Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : d;

export function normalize(raw: any): QqSettings {
  return {
    enable: bool(raw?.enable, DEFAULTS.enable),
    wsUrl: str(raw?.wsUrl, DEFAULTS.wsUrl),
    token: typeof raw?.token === 'string' ? raw.token.trim() : DEFAULTS.token,
    prefixes: list(raw?.prefixes, DEFAULTS.prefixes).map((p) => p.slice(0, 8)),
    allowGroups: list(raw?.allowGroups, DEFAULTS.allowGroups),
    allowPrivate: bool(raw?.allowPrivate, DEFAULTS.allowPrivate),
    sendAs: raw?.sendAs === 'record' || raw?.sendAs === 'file' ? raw.sendAs : DEFAULTS.sendAs,
    maxRecordSec: num(raw?.maxRecordSec, DEFAULTS.maxRecordSec, 5, 60),
    cooldownMin: num(raw?.cooldownMin, DEFAULTS.cooldownMin, 0, 1440),
    atSender: bool(raw?.atSender, DEFAULTS.atSender),
  };
}

export function load(): QqSettings {
  try {
    return normalize(JSON.parse(readFileSync(settingsFile, 'utf8')));
  } catch {
    return { ...DEFAULTS, prefixes: [...DEFAULTS.prefixes], allowGroups: [] };
  }
}

export function save(s: QqSettings): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(settingsFile, JSON.stringify(s, null, 2) + '\n', 'utf8');
}
