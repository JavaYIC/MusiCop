# MusiCop 项目约定

- 公开仓库是 `JavaYIC/MusiCop`，首个源码版本是 `1.0.0`。
- 用户明确要求 push 时，补丁版本加一次 `0.0.1`，同步更新 `package.json`、`package-lock.json` 和 iOS 工程的 `MARKETING_VERSION`。iOS 每次发布时递增 `CURRENT_PROJECT_VERSION`。同一批提交推送失败后重试，沿用该批版本。
- 用户明确要求 release 时，基于本次发布的源码版本构建 Windows x64 安装包，并在 GitHub Releases 发布对应的 `v<版本号>`。上传同次构建的 `MusiCop-Setup-<版本号>-x64.exe`、`latest.yml` 和构建生成的安装包 `.blockmap`。源码推送和安装包发布各按用户的指令执行。
- `npm run package:win` 只构建本地安装包。发布前核对 `latest.yml` 的版本、安装包文件名和 SHA-512。
- MusiCop 以 Windows 安装版作为日常入口。后续版本经 GitHub Releases 供应用内升级，用户点击「升级并重启」后更新同一份安装。
- 用户授权本机覆盖更新时，在现有构建会话内调用 `scripts/windows-desktop.ps1` 的 Inspect、Backup、Verify、Complete、Start 操作。备份统一放在 `D:\MusiCop-Backups`。由 Backup 创建私有目录、备份原程序和用户数据。新程序校验和资料复核都通过后，必须执行 Complete，按内容仅保留最近 3 个不同的可回滚程序版本，所有用户数据、源码、Git 历史和测试记录长期保留。D 盘不可用时停止更新，不回退到 C 盘。不要复用旧版临时部署脚本。
- 桌面会话只启动无控制台的 GUI 助手，禁止通过桌面快捷方式拉起 PowerShell 或 cmd 再启动播放器。检查原先是否正在运行，仅在原先已运行时重开，并确认未新增终端。详细步骤见 README。
- 发布构建放在临时构建目录或已忽略的 `release/`。日常更新只交付 GitHub Releases 上的同一套升级资源，避免在 `outputs/` 逐版堆放压缩包或额外安装包。
- 提交范围包含项目源码和项目所用资源。账号数据、用户配置、密钥、构建产物和临时文件留在本地。
