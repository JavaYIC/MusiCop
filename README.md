# MusiCop

MusiCop 是一款独立开发的音乐播放器。桌面端提供 Windows 和 macOS 构建，iOS 使用独立的原生工程。正式安装包在 [GitHub Releases](https://github.com/JavaYIC/MusiCop/releases) 发布。

## 使用

- 首次打开可以在「离线样曲」试用播放、暂停、进度、队列和逐行歌词。样曲是为本应用合成的器乐，歌词用于演示同步。
- 按 `Ctrl+K` 或 `⌘K` 聚焦搜索，使用上下键选择历史记录，回车搜索，`Esc` 收起候选列表。历史记录可以在搜索框下方清空。
- 在歌曲的「更多操作」里加入队列或歌单。打开本机歌单，使用「管理歌单」改名或删除。侧栏的本机歌单和置顶歌单都可以拖动排序，也能聚焦后用 `Alt+↑` 或 `Alt+↓` 调整位置。
- 点击左下角封面展开沉浸播放页，按 `Esc` 或点左上角返回。点击带时间的歌词可跳到对应位置。「词」按钮开关桌面歌词，浮层可每次微调 0.1 秒或归零。
- 顶栏调色盘更改主题色。设置可切换全局日间、黑夜和跟随系统，播放页也可独立设置。迷你播放器提供经典和自适应两种样式，自适应可切换横条、封面和宽屏形态。
- 「设置」中的语言选项可在简体中文和 English 之间切换，并保存到下次启动。
- 使用搜索框查找网易云歌曲和已安装插件中的歌曲。网易云的可用音源受账号权限、地区和曲库影响。
- 网易云只提供试听或暂无完整地址时，MusiCop 会查找可用的开放音源及已安装的动态音源。匹配到同一录音时，播放区会显示音源和署名。音源允许下载时，可以选保存位置下载完整文件。下载中关闭窗口会先询问是否继续，取消下载不会覆盖原文件。
- 首个内置开放音源为 Incompetech。音乐署名和测试曲目的原始发行页面见随包的「音乐来源与署名」。
- Fish 是内置的在线备用音源。其他音源未命中时，MusiCop 会用公开曲目编号查询 Fish，并核对曲名、歌手、专辑和实际播放时长。音源可用性会变化。若没有匹配的全曲，可以直接重试。扫码登录后会按账号的播放权限重试。
- 用网易云音乐手机 App 扫描「登录网易云」中的二维码，并在手机上确认。成功后可在歌单页查看自己的歌单及歌曲。
- 桌面端支持在「插件」中安装、停用和卸载本地 LX Music 脚本（`.js`）。当前支持网易云 `musicUrl`，网络访问限于受控的公网 HTTPS GET。兼容范围见 [音源插件说明](docs/PLUGINS.md)。
- 在「插件」中可以安装本地 JSON 清单。曲库插件的曲目会出现在搜索结果里。动态音源插件可以按公开歌曲编号解析网易云条目。清单格式见随包附带的插件说明和样例。

扫码确认会授予 MusiCop 一个网易云会话，用于读取账号、歌单和请求有权播放的音源。桌面端使用 Electron 安全存储，iOS 使用 Keychain。退出登录会移除本机会话，清理从账号歌单加入的临时队列。本机收藏、最近播放和自建歌单仍会保留。

桌面端保存本机资料时会保留上一份有效备份。保存失败时，可释放空间后点「重新保存」。如果资料损坏且无法恢复，应用会保留原文件并提示本次更改无法保存。

## 歌词插件

在桌面版「插件 → 歌词插件」中分别开关「逐字歌词 · 播放与生成」和「逐字歌词 · 日语学习」。两项默认开启，调整后立即生效。播放页设置中也可在移动端控制显示。音源 JSON 导入功能保持独立。

- 有原生逐字时间时，播放页、底栏和桌面歌词同步高亮。缺失或不匹配的行按原有歌词时间显示。日语歌曲在播放页点「学习」，再用「音」「词」切换罗马音和中文释义。按住 Shift 悬停可查词。日中词典离线运行，署名与许可见 `assets/study-NOTICE.md`。
- 桌面端「插件 → SOFA」可选择本机已配置的可信 SOFA 环境，里面须有配套 Python 运行时、模型和 `musio_pipeline.py`。应用会运行该目录中的代码。对已有逐行歌词、缺少逐字时间的歌曲，点「生成逐字」并选择匹配的本地录音。生成结果保存在本机资料目录的 `sofa-lyrics`，按来源、编号和歌词区分。关闭逐字显示不删除已生成的结果。
- 自动生成默认关闭。先指定本地音乐目录，开启后只在完整听完时查找该目录顶层的同名文件。可用歌名、歌手 - 歌名或网易云编号命名。只处理唯一匹配且时长相符的本地音频，不另存在线音频。生成会占用本机算力，支持取消，关闭逐字插件时暂停后续任务。未完成的队列不跨进程保留。

## 升级

桌面安装版启动后会检查 GitHub Releases 上的正式版本。发现较新版本时，标题栏会出现「升级并重启」。点击后，MusiCop 下载并校验安装包，安装完成后重新打开。如果仍有歌曲在下载或本机设置保存失败，应用会暂停升级并提示重试。macOS 的应用内升级使用已签名的发布包。iOS 通过系统提供的安装和更新渠道分发。

流声 0.4.0 的便携版需要手动安装一次 MusiCop 1.0.0。后续更新可从 MusiCop 界面发起。

## 开发

需要 Node.js 24 和 npm。执行 `npm ci` 安装依赖，`npm start` 启动桌面开发版，`npm run typecheck` 检查类型。在首次测试前和每次代码修改后，重新构建相应平台的资源。

- Windows 上执行 `npm run package:win`，在 `release/` 生成 Windows x64 安装包和升级清单。
- macOS 上执行 `npm run package:mac`，在 `release/` 生成 Apple Silicon 和 Intel 通用的 DMG 和用于升级的 ZIP。
- iOS 目标为 iOS 16 及以上。执行 `npm run build:ios` 构建 Web 资源。用 macOS 和 Xcode 26 或更新版本运行 `npm run ios:sync`，再用 `npx cap open ios` 在 Xcode 打开工程，选择签名团队并运行。

### 本地验证

| 命令 | 覆盖内容 |
| --- | --- |
| `npm test` | 数据读写与恢复、歌单、歌词、会话、插件、音频转发和下载边界 |
| `npm run build` → `npm run test:smoke` | Electron 播放、队列、插件、语言和隔离的登录会话 |
| `npm run build` → `node scripts/lyrics-smoke.mjs` | 隔离验证歌词插件组合、学习、查词、桌面同步、回退和重启持久化。加 `--exe=<路径>` 验证指定安装版 |
| `npm run package:win` → `npm run verify:win` | 检查 Windows 安装包的版本、大小、SHA-512、差分清单结构、更新来源与打包内容。指定输出目录时用 `npm run verify:win -- <目录>` |
| `npm run test:ui` | 桌面多尺寸、窗口、歌词、搜索和歌单、试听提示与重试、模拟升级、写入失败、关窗与损坏文件恢复 |
| `npm run build:ios` → `npm run test:mobile -- --channel=msedge` | 使用本机 Edge 测试手机和平板布局、触摸操作与音频 |
| `npm run test:mobile -- --webkit` | 使用 Playwright WebKit 运行同一套移动端用例 |

在 `test:ui` 或 `test:mobile` 的参数中加入 `--a11y`，可用 axe-core 检查当前可见界面的 WCAG A、AA 规则和常见无障碍问题。自动检查无法代替读屏软件实测。运行 `npm run bench:library` 依次打开 32 张模拟歌单，测量首批渲染、筛选耗时及回收后的渲染进程 JavaScript 堆大小。

移动端测试使用本机回环服务与模拟的原生账号、音源接口。没有 WebKit 测试内核时，执行 `npx playwright-core install webkit`。桌面测试使用临时资料目录，支持 `--exe=<可执行文件路径>`。只有验收真实在线接口时才给 `test:smoke` 传入 `--online`，会联网搜索、读取公开歌单和生成临时登录二维码。另加 `--download` 可独立检查 Incompetech 的《Fluffing a Duck》署名、取消保存、实际下载与 MP3 解码，临时副本在测试结束后清理。这两项实测均依赖外部服务。

[Apple 平台验收](https://github.com/JavaYIC/MusiCop/actions/workflows/apple-validation.yml)运行 iPhone 模拟器界面测试，以及 macOS 通用版打包和离线播放测试。iPhone 测试结果可在对应运行的附件中查看。

- `src/renderer` 管理共用界面、Vue 组件、语言资源、HTML Audio、队列和 LRC 歌词。
- `src/main` 管理窗口、歌单和音源调用，以及插件持久化。
- `src/preload` 只暴露经过校验的播放器接口。界面进程没有 Node.js 权限，插件清单没有执行代码的入口。
- `src/shared/contracts.ts` 定义主进程和界面之间的接口。
- `src/mobile` 提供 iOS 的播放器接口和触屏布局，`ios/` 保存 Capacitor 原生工程。

MusiCop 使用 TypeScript、Vue 和 Vite。桌面端通过本地 NeteaseCloudMusicApi Enhanced 接入网易云，iOS 由 Capacitor 原生层处理 HTTPS 请求。

技术资料 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security) · [NeteaseCloudMusicApiEnhanced npm 包](https://www.npmjs.com/package/@neteasecloudmusicapienhanced/api)
