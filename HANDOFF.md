# MusiCop 交接文档

最后更新：2026-12-18。用于在新会话中快速接上进度。

## 项目身份

- **名称**：MusiCop（原名"流声"），Electron + TypeScript + Vue + Capacitor 的第三方音乐播放器。
- **源码目录**：`C:\Users\Administrator\Documents\Codex\2026-12-07\neteasecloudmusicapi-neteasecloudmusicapi-neteasecloudmusicapi-neteasecloudmusic\work\LiuSheng`
- **公开仓库**：`https://github.com/JavaYIC/MusiCop`，分支 `main`
- **验收记录**：`..\MusiCop-QA\验收记录.html`（含 15 张实机截图、性能数据、逐曲播放记录）
- **项目约定**：见本目录 `AGENTS.md`，优先级最高，务必先读。

## 当前状态（2026-12-18）

- 源码版本 **1.0.2**，已提交并推送到 `origin/main`。
- 本次提交把 2026-12-14 那轮「全项目深度审查、修复与品质升级」的成果全部入库：50 个文件改动、27 个新增文件。
  内容包括界面体系重做（Radix UI Sand 中性色 + MusiCop 橙色品牌）、资料备份与损坏恢复、
  快速关窗数据丢失修复、账号隔离与插件权限撤销、歌单缓存与保存队列拆分、歌词解析模块化、
  「升级并重启」的重复点击与未保存数据保护，以及一整套本地验证脚本。
- `npm run typecheck` 通过；`npm test` 38/38 通过。

### 重要：本机安装版仍是旧的

本机 `C:\Users\Administrator\AppData\Local\Programs\musicop` 安装的是 **1.0.0**，
**不包含**上面这批审查成果。要用上新代码，需要重新构建并发布：

```
npm run package:win          # 生成 release/ 下的安装包与 latest.yml
npm run verify:win           # 核对版本、大小、SHA-512、差分清单
```

然后按用户指令决定是否发布 GitHub Releases。**未获明确指令不要自行发布。**

## 两条未解决的遗留问题

### 1. 备用音源（Fish）不稳定 — 优先级最高

2026-12-14 的验收中，六首歌（《多远都要在一起》《Pretender》等）曾连续播完整版，合计 25 分 37 秒、零跳转。
但相隔约两分钟的复测中，Fish 两个接口都能连接却都返回业务码 **404「歌曲不存在」**，六首全部取不到完整音频。

- 结论：**曾播通，但不能算稳定可用**，外部服务波动。
- 网易云公开歌曲播放、歌词、公开歌单、二维码登录不受影响，仍正常。
- 下一步方向：需要更可靠的音源方案或多重回退，不能只依赖 Fish 单一服务。

### 2. Apple 平台验收未完成

- 已完成：iPhone 模拟器界面测试、macOS 通用版打包与离线播放测试（GitHub Actions `apple-validation.yml`）。
- 未完成：**没有 Mac 实机**，iOS 真机与 macOS 签名包未做实机验收。
- iOS 工程版本已同步为 `MARKETING_VERSION = 1.0.2`，`CURRENT_PROJECT_VERSION = 1`（仅在发布时递增）。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 安装依赖（需 Node.js 24） |
| `npm run typecheck` | 主进程 + 渲染进程类型检查 |
| `npm test` | 数据读写与恢复、歌单、歌词、会话、插件、音频转发、下载边界、升级 |
| `npm run build` → `npm run test:smoke` | Electron 播放、队列、插件、语言、隔离登录会话 |
| `npm run package:win` → `npm run verify:win` | 构建并校验 Windows 安装包 |
| `npm run test:ui` | 桌面多尺寸、歌词、搜索、歌单、试听提示、模拟升级、写入失败、关窗恢复 |
| `npm run test:mobile -- --channel=msedge` | 移动端布局、触摸与音频 |
| `npm run bench:library` | 32 张歌单的首批渲染、筛选耗时与 JS 堆占用 |

`test:smoke` 加 `--online` 会联网搜索、读取公开歌单并生成临时二维码；加 `--download` 会实测下载与 MP3 解码。
两者都依赖外部服务，不要在离线环境用。

## 版本与发布规则（摘自 AGENTS.md）

- 用户明确要求 **push** 时：补丁版本加一次 `0.0.1`，同步 `package.json`、`package-lock.json`、iOS `MARKETING_VERSION`。
- 用户明确要求 **release** 时：基于当次源码版本构建 Windows x64 安装包，在 GitHub Releases 发布 `v<版本号>`，
  上传 `MusiCop-Setup-<版本号>-x64.exe`、`latest.yml` 和 `.blockmap`。
- 日常更新只走 GitHub Releases + 应用内「升级并重启」，**不要**在 `outputs/` 逐版堆放压缩包。
- 提交范围只含源码与项目所用资源；账号数据、用户配置、密钥、构建产物留在本地。

## 性能基线（2026-12-14 实测）

| 项目 | 结果 |
| --- | ---: |
| 启动至界面就绪 | 384 ms |
| 12,000 首歌单首批显示 | 49 ms |
| 12,000 首歌单筛选 | 11 ms |
| 连续切换 32 张歌单后的 JS 堆 | 5.96 MiB |

## 下一步建议

1. 决定 Fish 音源的替代或多重回退方案（这是用户最在意的功能）。
2. 重新构建并安装 1.0.2，让本机用上审查后的版本。
3. 有 Mac 时补做 iOS 真机与 macOS 签名包验收。
