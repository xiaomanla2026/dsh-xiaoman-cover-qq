# dsh-xiaoman-cover-qq

> 在 QQ 里点歌，在自己的电脑上唱，唱完把成品发回群里。

这是 [dsh-xiaoman-cover](https://github.com/xiaomanla2026/dsh-xiaoman-cover) 的 QQ 层。分离、换声、修音全在主插件里跑；这边只负责收消息、调学歌、把音频发回去。

> **两件套：这个插件不能单独用。**
> 真正的分离、换声、修音在 [dsh-xiaoman-cover](https://github.com/xiaomanla2026/dsh-xiaoman-cover) 里跑，这个插件只是 QQ 那一层。
> 只装这个：有人点歌，它会回一句「还缺唱歌插件」并给出安装地址；不会唱歌。
> 两个插件装在同一个 DSH 里，装完不用互相配置，点歌直接能用。

## 它怎么工作

```
群里有人发「唱 晴天」
        ↓
本插件按这个顺序找：
  ① 歌库里有成品        → 直接发，不重学
  ② localDirs 里有原文件 → 用本地文件学（无损比 B 站好）
  ③ 都没有              → 调 dsh-xiaoman-cover 搜 B 站
                          唯一命中 → 直接学
                          好几版   → 列出来（标题/作者/时长），
                                     回数字，或者回「周杰伦」「原唱」这类词去选
        ↓
主插件：六轨分离 → 拆主唱 → 去混响 → 换声 → 修音 → 定调（约 3 分钟）
        ↓
学完 → 本插件把 mix.mp3 发回那个群（@ 点歌的人）
```

`localDirs` 填你放无损/成品歌的目录（比如 `["F:/无损库", "F:/songs_final"]`），点歌会先在这里按歌名找，找到就不去 B 站。

所有群串行学歌（一首一首来，不抢显卡）；同一首歌 30 分钟内不会被重复点；没学成的歌 5 分钟内不能连着点。

## 前提

| 需要什么 | 说明 |
| --- | --- |
| DSH | 装了这个插件跑在 DSH 里 |
| [dsh-xiaoman-cover](https://github.com/xiaomanla2026/dsh-xiaoman-cover) | 真正干活的那个。它的 INSTALL.md 里的模型、显卡、SVC 桥一个都不能少 |
| 任意 OneBot 11 实现（NapCat / Lagrange / LLOneBot / go-cqhttp） | 把 QQ 消息转成事件推过来；三种接法见第 3 步 |
| QQ 小号 | 建议专门给机器人用，别拿主号 |

Windows / Linux 共用同一份源码和构建产物（`lib/` 是纯 JS）。Linux 上装 Node 22+、DSH 和 `ffmpeg`（放 PATH 里，`ffmpegPath` 可不填），OneBot 用 NapCat 的 Linux 版即可。

## 装

### 1. 先把唱歌那一套装好

严格按 [dsh-xiaoman-cover 的 INSTALL.md](https://github.com/xiaomanla2026/dsh-xiaoman-cover/blob/main/INSTALL.md) 走完，直到在 DSH 侧栏「小满的歌」里能正常学一首歌。

没有这一步，有人点歌时本插件只会回一句「还缺唱歌插件」并给出安装地址，不会唱歌。

### 2. 装本插件

**推荐：npm 版**（已经发到 npm，不用 clone）：

在 DSH profile 的 `package.json` 里两处加上它：

```json
{
  "dependencies": {
    "dsh-xiaoman-cover-qq": "^0.1.1"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-xiaoman-cover-qq"]
    }
  }
}
```

然后让 DSH 重新装依赖（或直接重启 DSH）。

**想改代码：从源码装**：

```bash
git clone https://github.com/xiaomanla2026/dsh-xiaoman-cover-qq.git D:/dsh-xiaoman-cover-qq
cd D:/dsh-xiaoman-cover-qq
npm install
npm run build
```

> 上面 `D:/dsh-xiaoman-cover-qq` 只是示例，换成你实际放插件的目录（没 D 盘就换 C: 或别的）。`link:` 里的路径必须和它对**字面完全一致**，否则插件装了不生效。

然后在 DSH profile 的 `package.json` 里两处加上它：

```json
{
  "dependencies": {
    "dsh-xiaoman-cover-qq": "link:D:/dsh-xiaoman-cover-qq"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-xiaoman-cover-qq"]
    }
  }
}
```

### 3. 让 QQ 端把事件推给本插件

本插件不绑死 NapCat，任何**说 OneBot 11 协议**的 QQ 端都行（NapCat、Lagrange、LLOneBot、go-cqhttp 等）。三种接法任选一种，用 `mode` 切换：

**A. `mode: "ws-client"`（默认）——我们去连它**

在对方的配置里开一个 WebSocket **服务端**。以 NapCat 的 `onebot11.json` 为例：

```json
{
  "network": {
    "websocketServers": [
      {
        "name": "dsh-sing",
        "enable": true,
        "host": "127.0.0.1",
        "port": 12551,
        "messagePostFormat": "array",
        "token": "换成你自己的随机串",
        "heartInterval": 30000
      }
    ]
  }
}
```

本插件填 `"wsUrl": "ws://127.0.0.1:12551"`，`token` 用同一个。消息格式给 `array` 或 `string`（CQ 码）都能解析。

**B. `mode: "ws-server"`——让它来连我们**

有些 QQ 端只会主动连出去，或者不方便开远端监听。这时在它的配置里填本插件地址：

```
ws://<本插件所在机器>:12554/?access_token=<同一个 token>
```

本插件这边填 `"listenHost": "127.0.0.1"`、`"listenPort": 12554`、`"token": "<同一个>"`。它连上来之后，收事件和调 API（`get_login_info`、发语音）走同一条连接。

**C. `mode: "http"`——它把事件 POST 过来**

go-cqhttp 的 HTTP 上报那种。对方「上报地址」填 `http://<本插件所在机器>:12554/`；本插件回消息时反过来调它的 API，地址写在 `"apiUrl"`（go-cqhttp 默认 `http://127.0.0.1:3000`）。这个端口同时也能接 `ws-server`，互不冲突。

要点：

- 三种都只监听 `127.0.0.1`，别开公网。
- `token` 三种接法通用；对方没设就留空。
- 想知道现在用哪种、连没连上、登的哪个号，私聊发「唱歌状态」。

### 4. 写设置

不想手改也行：DSH 重启后侧栏会有「**点歌设置**」，勾群、开私聊、点保存，重启后生效。下面这是手改的路子。


`~/.dsh/dsh-xiaoman-cover-qq/settings.json`：

> **默认不响应任何人**：`allowGroups` 为空时一个群都不接，`allowPrivate: false` 时私聊也不接。想让它点歌，把群号填进 `allowGroups`；私聊要点就把 `allowPrivate` 改 `true`。

```json
{
  "enable": true,
  "mode": "ws-client",
  "wsUrl": "ws://127.0.0.1:12551",
  "token": "对方配的那个 token，没有就留空",
  "listenHost": "127.0.0.1",
  "listenPort": 12554,
  "apiUrl": "http://127.0.0.1:3000",
  "prefixes": ["唱", "点歌", "翻唱"],
  "allowGroups": ["你的群号"],
  "allowPrivate": false,
  "sendAs": "auto",
  "maxRecordSec": 50,
  "splitRecord": true,
  "maxParts": 12,
  "candidateCount": 4,
  "pickTimeoutMin": 10,
  "ffmpegPath": "",
  "localDirs": ["D:/songs_final", "D:/无损库"],
  "cooldownMin": 30,
  "atSender": true
}
```

### 5. 重启 DSH

重启后群里发一句 `唱 晴天`。顺序是：已经学会的直接放 → `localDirs` 里找到本地音源就用它学 → 都没有才去 B 站搜。B 站上同名版本不止一个时，机器人会先把候选列出来让你回数字选，选好才开始学；只有唯一命中时才会直接开始。

第一首会慢（要搜、要分离、要换声），日志里能看到进度。

## 设置项

| 键 | 默认 | 意思 |
| --- | --- | --- |
| `enable` | `true` | 关掉就不连 QQ |
| `mode` | `ws-client` | `ws-client` 我们连对方 / `ws-server` 对方连我们 / `http` 对方 POST 事件过来 |
| `wsUrl` | `ws://127.0.0.1:12551` | mode=ws-client 时对方的 WebSocket 地址，不是 DSH 的网址 |
| `token` | `""` | 对方配的 access token；没配就留空。三种接法通用 |
| `listenHost` | `127.0.0.1` | mode=ws-server / http 时本插件监听在哪，别写 0.0.0.0 |
| `listenPort` | `12554` | 本插件监听的端口（那两种接法用得到） |
| `apiUrl` | `http://127.0.0.1:3000` | mode=http 时回发消息调对方 API 的地址 |
| `prefixes` | `["唱","点歌","翻唱"]` | 命中任意一个就当成点歌 |
| `allowGroups` | `[]` | 只在这些群响应；**空 = 一个群都不响应**（要填群号才会点歌） |
| `allowPrivate` | `false` | 私聊也能点（默认关） |
| `sendAs` | `auto` | `auto` 长的切段发语音、短的直接发语音；`record` 一律发语音；`file` 一律发文件。**语音条会被 QQ 再编码一遍（码率低、有一点底噪），要原音质选 `file`**；设置页「发出去的方式」也能直接选 |
| `maxRecordSec` | `50` | 每段语音最长多少秒（QQ 语音上限约 60 秒，超了会变成文件下载） |
| `splitRecord` | `true` | 超过 `maxRecordSec` 时切成几段语音发 |
| `maxParts` | `12` | 最多切几段；要切更多段就直接发整首文件 |
| `candidateCount` | `4` | 搜到多个版本时最多列几个让人选 |
| `pickTimeoutMin` | `10` | 列出版本后等你回数字的分钟数，过了就作废 |
| `ffmpegPath` | `""` | 切片用的 ffmpeg；空 = 用 PATH 里的，Windows 建议写绝对路径 |
| `localDirs` | `[]` | 本地无损库 / 生音源目录（最多往下翻四层）。点歌先在这里按文件名找，找到就直接学，音质比 B 站好；**别放已经混好的成品**，那会被当成生音源再分离一遍；空 = 只在 B 站搜 |
| `cooldownMin` | `30` | 同一首歌的冷却分钟 |
| `atSender` | `true` | 回复时 @ 点歌的人 |

## 联网与权限

| 做什么 | 碰什么 |
| --- | --- |
| **本机网络** | 连你配的 OneBot 网关（默认 `ws://127.0.0.1:12551`，只连本机回环或你填的地址） |
| **外网** | 基本没有；学歌和发歌都由主插件（dsh-xiaoman-cover）处理 |
| **写** | `~/.dsh/dsh-xiaoman-cover-qq/`（settings.json、status.json、boot.log） |
| **QQ** | 只在你填了群号/开了私聊后才收发；默认一个群都不接 |

默认不接任何群、不开私聊，这是插件市场的安全要求。

## 限制

- 只支持 OneBot 11；go-cqhttp 已经停更，推荐 NapCat 或 Lagrange。
- 长歌切段要用 ffmpeg：装了并放进 PATH，或者把 `ffmpegPath` 写成绝对路径。没有 ffmpeg 时会退回「整首发文件」。
- 学歌时长取决于主插件那套链路，AMD 卡约 3 分钟一首，N 卡更快。
- 换声桥由主插件按需自动起停（学歌/重唱时起、完成即收），点歌侧不用管；若换声失败，主插件任务标签会明确写「换声失败，成品是原唱」。
- 不支持合唱、不支持指定音源（想换音源就在群里说歌名，主插件按默认顺序找）。
- 同一群并发会被挡：正在学一首时再点会回「还有一首在学」。

## 🐞 遇到问题

到 [GitHub Issues](https://github.com/xiaomanla2026/dsh-xiaoman-cover-qq/issues) 提，写清主插件版本（`npm view dsh-xiaoman-cover version`）和报错原文。

## 升级须知（0.4.5）

- 要配合「小满的歌」0.4.4 使用：DSH 插件页把主插件 `dsh-xiaoman-cover` 更新到 0.4.4，本插件 `dsh-xiaoman-cover-qq` 更新到 0.4.5。
- 0.4.5 起调软件接口会带 QQ 接入凭据（`x-xiaoman-client: qq` + `x-xiaoman-token`）。更新后第一次用，打开软件 **更多 → 接入记录**，把「QQ 点歌」点「允许」；不点会被软件拦下并留痕。
- 旧版 0.4.4 不带凭据，在 0.4.4 主插件 + 新软件上会被拒（403），所以三个点歌插件要一起更新到 0.4.5。
- 设置（允许的群、私聊 QQ、发送方式）还在 `~/.dsh/dsh-xiaoman-sing-qq/settings.json`，升级不会丢。
- Windows 桌面版 0.4.4 换了新安装器：先卸载旧版「小满的歌」再手动装新包（别点旧版的「立即更新」）；数据在 `%USERPROFILE%\.dsh\dsh-xiaoman-cover` 不动。

## 更新记录

- **0.4.5（2026-12-24，点歌插件线）**：① 调软件时带 **QQ 接入凭据**（`x-xiaoman-client: qq` + `x-xiaoman-token`，读自软件数据目录 `access.json`；没被批准会被软件拦下并留痕）；② 任务带**来源 origin**（QQ 群名、群号、点歌人昵称、QQ 号，私聊带私聊来源），软件主页会显示「QQ 群「…」递交的任务 · 要翻唱《…》」+ 只读工作流，软件「更多 → 接入记录」也能按来源看到每次点歌；③ 保持：本地无损优先（`localDirs`）、多版本先列候选让点歌人挑编号（`candidateCount` / `pickTimeoutMin`）、语音条/文件发送方式；④ 设置页「点歌设置」在 DSH 侧栏（允许点歌的群、允许私聊点歌的 QQ 号、连接 QQ 的方式、发出去的方式），保存后重启 DSH 生效。
- **2026-12-23（兼容新版 0.4.4-dev / 提示）**：新版 Rust 壳主插件/桌面软件接口不变，无需改配置；点歌成功后把 `job.warning` 或 label「注意：…」提示（换声失败成品是原唱、可能多人/双人合唱拆主唱没分干净等）发出来提醒点歌人；README 补充新版兼容说明与新版软件无 Node/新旧安装包体积区别。


- **0.4.4**（2026-12-20，点歌插件独立版本线）：**与「小满的歌」0.4.3 同步参数/接口**（点歌插件统一版本线；上一线上版 0.4.0，本版 0.4.4）。
  - 修正点歌搜到的 B 站视频信息字段：主插件 0.4.3 的 `search()` 返回 `up` / `durationSec`（旧代码只认 `author` / `duration`），候选列表现在能正确显示 UP 主和时长，学歌时也把正确的原唱/UP 主作为 `artist` 传给软件、带上 `page`。
  - `GET /api/dsh-xiaoman-cover-qq/status` 新增 `params`，私聊发「唱歌状态」也会多一行：软件当前生效的配方（几档/步数）、音色、和声/伴奏混音比例、音高/分离引擎——直接读主插件 `ctx.get('dsh-xiaoman-cover').params()`（与软件 `/studio` 同源），点歌时仍完全按软件当前设置执行，不另存一份默认值。
  - 版本号随五端统一为 0.4.3；README 修正：换声桥已在 0.4.3 改为按需自动起停。
- **0.1.4**（2026-12-09）：只补文档——把 0.1.3 的更新说明补进来，无功能变化。
- **0.1.3**（2026-12-09）：支持 DSH 0.2.3。路由对两种宿主兼容（0.2.2 的 `connection.fetch` / 0.2.3 的 `webServer`）；修了在 0.2.3 上因 `connection` 没有 `fetch` 而加载报错的问题。
- **0.1.2**（2026-12-09）：私聊白名单（`privateIds`），陌生人私聊不能再点歌。

## 许可

PolyForm Noncommercial License 1.0.0（非商业）+ **NO CLAUDE 附加条款**（与「小满的歌」桌面软件、DSH 主插件一致；英文全文见仓库 LICENSE 末尾）。允许个人学习、研究、爱好、非营利组织免费使用、修改、再分发；不允许商业用途或收费分发；不向 Anthropic / Claude 等 Excluded Party 授予许可，不得用于训练或开发此类模型。主插件 fork 自 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab)（MIT），保留上游署名。
