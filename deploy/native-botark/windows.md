# Windows 原生 BotArk

这套构建将 AI Anywhere 的账号目录和文本请求接口加到 BotArk v0.18.0。它运行在登录 Windows 的用户账户下，使用上游 BotArk 自己的工作区选择与单实例机制。原生接口在本机监听 `127.0.0.1:19473`。中继通过专用 SSH 隧道访问它，只接收助手名称、状态和被分配任务的回复。

## 构建和并排安装

准备独立的 BotArk v0.18.0 Git 检出、Node 22.19 或以上版本，以及 Electron v45.4.1 的官方 Windows x64 ZIP 安装包。脚本会核对 Git 提交和安装包 SHA-256，在构建机运行上游类型检查，再将运行时和生产依赖放入一个新的目录。[Electron 官方发行页](https://github.com/electron/electron/releases/tag/v45.4.1)

```powershell
$out = Join-Path $env:LOCALAPPDATA 'Programs\AI Anywhere BotArk\v0.18.0-native-1'
.\deploy\native-botark\package-windows.ps1 -Checkout D:\src\botark -ElectronZip D:\downloads\electron-v45.4.1-win32-x64.zip -OutputDirectory $out
```

## 启动和接入

1. 在 Windows 和中继配置专用隧道。令牌默认保存在 `%LOCALAPPDATA%\AIAnywhere\BotArkNative\host.token`，也可用 `BOTARK_NATIVE_TOKEN_FILE` 指定。中继读取独立的 Windows 令牌文件。[隧道和权限设置](windows-tunnel.md)
2. 等当前 BotArk 对话完成，正常退出官方桌面版。启动新目录里的 `BotArk-Anywhere.exe`。BotArk 会按自己的规则载入本机工作区。若某个助手提示登录，在该助手自己的登录窗口完成验证。
3. 在 AI Anywhere 中继设置 `BRIDGE_BOTARK_WINDOWS_NATIVE_URL`。直连 Windows 隧道时填 `http://127.0.0.1:19474`，经独立的 Linux 主机中转时填 `http://127.0.0.1:19475`。将 `BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE` 指向中继上的 `/etc/aianywhere-botark-relay/windows-token`，并将 `BRIDGE_BOTARK_WINDOWS_NAME` 设为电脑的显示名。云端 BotArk 使用自己原有的地址和令牌文件。
4. 在 AI Anywhere 工作台的 **Muse / Dot / Cue** 页面选电脑名。管理员可将在线账号加入项目。Cue 使用该电脑上 BotArk 已选定的账号和 Agent。若同一助手也绑定了云端，按设备名称选择执行位置。关闭 Windows 或退出 BotArk 后，这台电脑的通道会离线。

Codex 和 agy 的本地 MCP 服务读取同一份账号目录。Muse、Dot 和普通登录的 Cue 按原文发送。通过 Cue OpenAPI 密钥登录时，连接器会在消息末尾附加可见的请求标记，用于同一会话中有相同提问时辨认本次回复。

可为 `BotArk-Anywhere.exe` 创建名为 **BotArk - AI Anywhere** 的快捷方式。将该快捷方式放在当前用户的 `shell:startup` 文件夹，可在登录 Windows 时启动本机节点。移除启动文件夹中的这一项即可取消自动启动。

需要回到官方桌面版时，正常退出 `BotArk-Anywhere.exe`，用原来的 BotArk 快捷方式启动官方应用。
