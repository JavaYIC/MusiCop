# MusiCop 项目约定

- 公开仓库是 `JavaYIC/MusiCop`，首个源码版本是 `1.0.0`。
- 用户明确要求 push 时，补丁版本加一次 `0.0.1`，同步更新 `package.json` 和 `package-lock.json`。同一批提交推送失败后重试，沿用该批版本。
- 用户明确要求 release 时，基于本次发布的源码版本构建 Windows x64 安装包，并在 GitHub Releases 发布对应的 `v<版本号>`。上传同次构建的 `MusiCop-Setup-<版本号>-x64.exe`、`latest.yml` 和构建生成的安装包 `.blockmap`。源码推送和安装包发布各按用户的指令执行。
- `npm run package:win` 只构建本地安装包。发布前核对 `latest.yml` 的版本、安装包文件名和 SHA-512。
- 提交范围包含项目源码和项目所用资源。账号数据、用户配置、密钥、构建产物和临时文件留在本地。
