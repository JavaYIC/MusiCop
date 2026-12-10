# MusiCop

MusiCop 是一款独立开发的音乐播放器。桌面端提供 Windows 和 macOS 构建，iOS 使用独立的原生工程。正式安装包在 [GitHub Releases](https://github.com/JavaYIC/MusiCop/releases) 发布。

## 使用

- 首次打开可以在「离线样曲」试用播放、暂停、进度、队列和逐行歌词。样曲是为本应用合成的器乐，歌词用于演示同步。
- 顶栏搜索记录最近关键词，前进和后退可切换访问过的页面。侧栏可查看最近播放、收藏歌曲、新建本地歌单和固定网易云歌单。
- 点击左下角封面展开沉浸播放页，点顶部展开键返回。《词》按钮开关桌面歌词，桌面歌词浮层可每次微调 0.1 秒或归零。
- 顶栏调色盘更改主题色。设置可切换全局日间、黑夜和跟随系统，播放页也可独立设置。迷你播放器提供经典和自适应两种样式，自适应可切换横条、封面和宽屏形态。
- 「设置」中的语言选项可在简体中文和 English 之间切换，并保存到下次启动。
- 使用搜索框查找网易云歌曲和已安装插件中的歌曲。网易云的可用音源受账号权限、地区和曲库影响。
- 网易云只提供试听或暂无完整地址时，MusiCop 会查找可用的开放音源及已安装的动态音源。匹配到同一录音时，播放区会显示音源和署名。音源允许下载时，可以选保存位置下载完整文件。
- 首个内置开放音源为 Incompetech。音乐署名和测试曲目的原始发行页面见随包的「音乐来源与署名」。
- Fish 是内置的在线备用音源。其他音源未命中时，MusiCop 会用公开曲目编号查询 Fish，并核对曲名、歌手、专辑和实际播放时长。
- 未匹配到可用音源时，访客仍可以扫码登录并重试当前歌曲。
- 用网易云音乐手机 App 扫描「登录网易云」中的二维码，并在手机上确认。成功后可在歌单页查看自己的歌单及歌曲。
- 在「插件」中可以安装本地 JSON 清单。曲库插件的曲目会出现在搜索结果里。动态音源插件可以按公开歌曲编号解析网易云条目。清单格式见随包附带的插件说明和样例。

扫码确认会授予 MusiCop 一个网易云会话，用于读取账号、歌单和请求有权播放的音源。桌面端使用 Electron 安全存储，iOS 使用 Keychain。退出登录会移除本机会话。

## 升级

桌面安装版启动后会检查 GitHub Releases 上的正式版本。发现较新版本时，标题栏会出现「升级并重启」。点击后，MusiCop 下载并校验安装包，安装完成后重新打开。macOS 的应用内升级使用已签名的发布包。iOS 通过系统提供的安装和更新渠道分发。

流声 0.4.0 的便携版需要手动安装一次 MusiCop 1.0.0。后续更新可从 MusiCop 界面发起。

## 开发

需要 Node.js 24 和 npm。执行 `npm ci` 安装依赖，`npm start` 启动桌面开发版，`npm run typecheck` 检查类型。运行 `npm run test:smoke` 可验证桌面界面、离线样曲和插件。

- Windows 上执行 `npm run package:win`，在 `release/` 生成 Windows x64 安装包和升级清单。
- macOS 上执行 `npm run package:mac`，在 `release/` 生成 Apple Silicon 和 Intel 通用的 DMG 和用于升级的 ZIP。
- iOS 目标为 iOS 16 及以上。执行 `npm run build:ios` 构建 Web 资源。用 macOS 和 Xcode 26 或更新版本运行 `npm run ios:sync`，再用 `npx cap open ios` 在 Xcode 打开工程，选择签名团队并运行。

[Apple 平台验收](https://github.com/JavaYIC/MusiCop/actions/workflows/apple-validation.yml)运行 iPhone 模拟器界面测试，以及 macOS 通用版打包和离线播放测试。iPhone 测试结果可在对应运行的附件中查看。

- `src/renderer` 管理共用界面、Vue 组件、语言资源、HTML Audio、队列和 LRC 歌词。
- `src/main` 管理窗口、歌单和音源调用，以及插件持久化。
- `src/preload` 只暴露经过校验的播放器接口。界面进程没有 Node.js 权限，插件清单没有执行代码的入口。
- `src/shared/contracts.ts` 定义主进程和界面之间的接口。
- `src/mobile` 提供 iOS 的播放器接口和触屏布局，`ios/` 保存 Capacitor 原生工程。

MusiCop 使用 TypeScript、Vue 和 Vite。桌面端通过本地 NeteaseCloudMusicApi Enhanced 接入网易云，iOS 由 Capacitor 原生层处理 HTTPS 请求。

技术资料 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security) · [NeteaseCloudMusicApiEnhanced npm 包](https://www.npmjs.com/package/@neteasecloudmusicapienhanced/api)
