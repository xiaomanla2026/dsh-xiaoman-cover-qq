/** 把 OneBot 的 message 数组拼成纯文本：只要文字段，@ 和图片都不算 */
export function plainText(message: unknown): string {
  if (typeof message === 'string') return message.trim();
  if (!Array.isArray(message)) return '';
  return message
    .filter((seg: any) => seg?.type === 'text')
    .map((seg: any) => String(seg?.data?.text ?? ''))
    .join('')
    .trim();
}

/** 名字里这些开头的词去掉：「唱一首晴天」→「晴天」 */
const LEAD = /^(?:一首|首|一曲|曲|一个|个|一下|下|来|听听|听|\s)+/;
const WRAP = /^[《「『“"'\[]+|[》」』”"'\]]+$/g;

/**
 * 从一句话里认出想听什么歌；不是点歌就返回 null。
 * 规则故意保守：必须是前缀开头，避免把「唱歌好好听」这种闲聊当成点歌。
 */
export function parseCommand(text: string, prefixes: string[]): string | null {
  let t = text.trim();
  if (!t) return null;
  if (t.startsWith('/')) t = t.slice(1).trim();
  for (const p of prefixes) {
    if (!p || !t.startsWith(p)) continue;
    let name = t.slice(p.length).trim();
    name = name.replace(LEAD, '').replace(WRAP, '').trim();
    // 单字歌名太少，容易是「唱啊」这类闲聊
    if (name.length >= 2 && name.length <= 60) return name;
  }
  return null;
}
