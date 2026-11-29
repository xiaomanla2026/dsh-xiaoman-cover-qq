# dsh-xiaoman-sing-qq

> 在 QQ 里点歌，在自己的电脑上唱，唱完把成品发回群里。

这是 [dsh-xiaoman-sing](https://github.com/xiaomanla2026/dsh-xiaoman-sing) 的 QQ 层。分离、换声、修音全在主插件里跑；这边只负责收消息、调学歌、把音频发回去。

## 它怎么工作

```
群里有人发「唱 晴天」
        ↓
本插件收到 → 调 dsh-xiaoman-sing 搜 B 站 → 挑第一个结果学（约 3 分钟）
        ↓
主插件：六轨分离 → 拆主唱 → 去混响 → 换声 → 修音 → 定调
        ↓
学完 → 本插件把 mix.mp3 发回那个群（@ 点歌的人）
```

同一群同一时间只学一首；同一首歌 30 分钟内不会被重复点。

## 前提

| 需要什么 | 说明 |
| --- | --- |
| DSH | 装了这个插件跑在 DSH 里 |
| [dsh-xiaoman-sing](https://github.com/xiaomanla2026/dsh-xiaoman-sing) | 真正干活的那个。它的 INSTALL.md 里的模型、显卡、SVC 桥一个都不能少 |
| NapCat（或任意 OneBot 11 实现） | 负责把 QQ 消息转成 WebSocket 事件 |
| QQ 小号 | 建议专门给机器人用，别拿主号 |

## 装

### 1. 先把唱歌那一套装好

严格按 [dsh-xiaoman-sing 的 INSTALL.md](https://github.com/xiaomanla2026/dsh-xiaoman-sing/blob/main/INSTALL.md) 走完，直到在 DSH 侧栏「小满的歌」里能正常学一首歌。

没有这一步，本插件收到点歌也只能回你「唱歌插件没在跑」。

### 2. 起 NapCat 并登录

NapCat 是 QQ 协议端。下载运行后扫码登录，然后在它的配置里开一个 WebSocket **服务端**（不是客户端）。

配置文件一般在 `napcat-data/config/onebot11.json`：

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

要点：

- `messagePostFormat` 必须是 `array`，本插件按消息段数组解析。
- `token` 自己随便生成一串，本插件要用同一个。
- 只监听 `127.0.0.1`，别开公网。

### 3. 装本插件

```bash
git clone https://github.com/xiaomanla2026/dsh-xiaoman-sing-qq.git D:/dsh-xiaoman-sing-qq
cd D:/dsh-xiaoman-sing-qq
npm install
npm run build
```

然后在 DSH profile 的 `package.json` 里两处加上它：

```json
{
  "dependencies": {
    "dsh-xiaoman-sing-qq": "link:D:/dsh-xiaoman-sing-qq"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-xiaoman-sing-qq"]
    }
  }
}
```

### 4. 写设置

`~/.dsh/dsh-xiaoman-sing-qq/settings.json`：

```json
{
  "enable": true,
  "wsUrl": "ws://127.0.0.1:12551",
  "token": "和 NapCat 里那个一样",
  "prefixes": ["唱", "点歌", "翻唱"],
  "allowGroups": [],
  "allowPrivate": true,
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
| `wsUrl` | `ws://127.0.0.1:12551` | NapCat 的 WebSocket 地址，不是 DSH 的网址 |
| `token` | `""` | NapCat 里配的 access token；没配就留空 |
| `prefixes` | `["唱","点歌","翻唱"]` | 命中任意一个就当成点歌 |
| `allowGroups` | `[]` | 只在这些群响应；空 = 所有群 |
| `allowPrivate` | `true` | 私聊也能点 |
| `sendAs` | `auto` | `auto` 长的切段发语音、短的直接发语音；`record` 一律发语音；`file` 一律发文件 |
| `maxRecordSec` | `50` | 每段语音最长多少秒（QQ 语音上限约 60 秒，超了会变成文件下载） |
| `splitRecord` | `true` | 超过 `maxRecordSec` 时切成几段语音发 |
| `maxParts` | `12` | 最多切几段；要切更多段就直接发整首文件 |
| `candidateCount` | `4` | 搜到多个版本时最多列几个让人选 |
| `pickTimeoutMin` | `10` | 列出版本后等你回数字的分钟数，过了就作废 |
| `ffmpegPath` | `""` | 切片用的 ffmpeg；空 = 用 PATH 里的，Windows 建议写绝对路径 |
| `localDirs` | `[]` | 本地无损库 / 生音源目录（最多往下翻两层）。点歌先在这里按文件名找，找到就直接学，音质比 B 站好；**别放已经混好的成品**，那会被当成生音源再分离一遍；空 = 只在 B 站搜 |
| `cooldownMin` | `30` | 同一首歌的冷却分钟 |
| `atSender` | `true` | 回复时 @ 点歌的人 |

## 限制

- 只支持 OneBot 11；go-cqhttp 已经停更，推荐 NapCat 或 Lagrange。
- 长歌切段要用 ffmpeg：装了并放进 PATH，或者把 `ffmpegPath` 写成绝对路径。没有 ffmpeg 时会退回「整首发文件」。
- 学歌时长取决于主插件那套链路，AMD 卡约 3 分钟一首，N 卡更快。
- 换声要 SVC 桥在跑；桥没起时主插件会降级成原声，成品照样能听。
- 不支持合唱、不支持指定音源（想换音源就在群里说歌名，主插件按默认顺序找）。
- 同一群并发会被挡：正在学一首时再点会回「还有一首在学」。

## 许可

MIT。主插件 fork 自 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab)。
