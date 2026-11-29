/**
 * OneBot 11 的 WebSocket 客户端：NapCat / Lagrange / go-cqhttp 都能连。
 * 只用 Node 自带的全局 WebSocket（Node 22+），不引第三方包。
 */

type Ev = Record<string, any>;
type Waiter = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class OneBot {
  private ws: WebSocket | null = null;
  private seq = 1;
  private readonly pending = new Map<number, Waiter>();
  private readonly handlers = new Set<(ev: Ev) => void>();
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private self = '';

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly log: (s: string) => void,
  ) {}

  /** 登录的机器人账号（收到第一个事件后才知道） */
  get selfId(): string {
    return this.self;
  }

  get connected(): boolean {
    return this.ws?.readyState === 1;
  }

  on(fn: (ev: Ev) => void): void {
    this.handlers.add(fn);
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    for (const [, w] of this.pending) {
      clearTimeout(w.timer);
      w.reject(new Error('连接已关闭'));
    }
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      /* 已经关了 */
    }
    this.ws = null;
  }

  private open(): void {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      // Node 的全局 WebSocket 支持第二个参数带 headers（undici 实现）
      ws = this.token
        ? new WebSocket(this.url, { headers: { authorization: 'Bearer ' + this.token } } as any)
        : new WebSocket(this.url);
    } catch (err) {
      this.log('连不上 ' + this.url + '：' + (err as Error).message);
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.log('已连上 ' + this.url);
    ws.onmessage = (event) => this.dispatch(String((event as MessageEvent).data ?? ''));
    ws.onerror = () => this.log('连接出错（NapCat 没开？地址或 token 不对？）');
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.stopped) this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.open();
    }, 3000);
  }

  private dispatch(raw: string): void {
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (data?.echo !== undefined && data?.echo !== null) {
      const id = Number(data.echo);
      const w = this.pending.get(id);
      if (!w) return;
      this.pending.delete(id);
      clearTimeout(w.timer);
      if (data.status === 'ok' || data.retcode === 0) w.resolve(data.data);
      else w.reject(new Error(String(data?.wording ?? data?.message ?? 'OneBot 调用失败')));
      return;
    }
    if (data?.self_id) this.self = String(data.self_id);
    for (const fn of this.handlers) {
      try {
        fn(data as Ev);
      } catch (err) {
        this.log('处理事件出错：' + (err as Error).message);
      }
    }
  }

  /** 调一个 OneBot 动作，等它的回执 */
  call(action: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<any> {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error('还没连上 QQ'));
    const echo = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error('等 ' + action + ' 回执超时'));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ action, params, echo }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(err as Error);
      }
    });
  }

  sendGroup(groupId: string, message: unknown[]): Promise<any> {
    return this.call('send_group_msg', { group_id: Number(groupId), message });
  }

  sendPrivate(userId: string, message: unknown[]): Promise<any> {
    return this.call('send_private_msg', { user_id: Number(userId), message });
  }
}
