/** CQ 码（messagePostFormat: "string" 的实现会用，比如 go-cqhttp 的纯文本模式）：整段扔掉 */
const CQ = /\[CQ:[^\]]*\]/g;
function unescapeCq(s: string): string {
  return s
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&');
}

/** 把 OneBot 的 message 拼成纯文本：只要文字，@ 和图片都不算；消息段数组和 CQ 码字符串都认 */
export function plainText(message: unknown): string {
  if (typeof message === 'string') return unescapeCq(message.replace(CQ, '')).trim();
  if (!Array.isArray(message)) return '';
  return message
    .filter((seg: any) => seg?.type === 'text')
    .map((seg: any) => String(seg?.data?.text ?? ''))
    .join('')
    .trim();
}

/** 开头这些词去掉：「唱一首晴天」→「晴天」 */
const LEAD = /^(?:帮我|给我|我想听|想听|我要听|要听|点一首|点一个|点个|点|来一首|来一个|来|听听|听|翻唱|唱|一首|首|一曲|曲|一个|个|一下|下|的|，|,|:|：|\s)+/;
/** 结尾的标点与空白 */
const TAIL = /[\s\u3000，,。.!！?？~～…、:：;；_)）」』”"'\]]+$/;
/** 结尾的语气词：「慢慢喜欢你吧」→「慢慢喜欢你」 */
const TAIL_WORD = /(?:吧|呀|啊|嘛|呢|哦|噢|喔|哈|啦|呗|咯|咧|哟|哒|呐|嘞)+$/;
const WRAP = /^[《「『“"'\[]+|[》」』”"'\]]+$/g;

function stripTail(raw: string): string {
  let out = raw;
  for (let i = 0; i < 5; i++) {
    const before = out;
    out = out.replace(TAIL_WORD, '').replace(TAIL, '').trim();
    if (out === before) break;
  }
  return out;
}

/** 「唱 慢慢喜欢你 吧」→「慢慢喜欢你」：去前缀、尾部语气词与标点、书名号，折空白 */
export function cleanName(raw: string, prefixes: string[]): string {
  let t = raw.replace(/\u3000/g, ' ').trim();
  if (t.startsWith('/')) t = t.slice(1).trim();
  for (const p of prefixes) {
    if (p && t.startsWith(p)) {
      t = t.slice(p.length);
      break;
    }
  }
  t = stripTail(t).replace(LEAD, '');
  t = stripTail(t).replace(WRAP, '');
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * 从一句话里认出想听什么歌；不是点歌就返回 null。
 * 必须以前缀开头，避免把「唱歌好好听」这种闲聊当成点歌。
 */
export function parseCommand(text: string, prefixes: string[]): string | null {
  const t = text.replace(/\u3000/g, ' ').trim();
  if (!t) return null;
  const body = t.startsWith('/') ? t.slice(1).trim() : t;
  if (!prefixes.some((p) => p && body.startsWith(p))) return null;
  const name = cleanName(body, prefixes);
  // 「唱歌真好听」「唱歌好好听」这类闲聊别当点歌：前缀「唱」后面直接跟「歌」的，是动词不是歌名
  if (body.startsWith('唱') && name.startsWith('歌')) return null;
  // 单字歌名太少，容易是「唱啊」这类闲聊
  if (name.length >= 2 && name.length <= 60) return name;
  return null;
}
