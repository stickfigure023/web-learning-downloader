# Windows 安装与首次同步

使用 Windows x64、Chrome 120 或更新版本，以及你自己的清华网络学堂帐号。首次试用可以先选一个空文件夹。

## 1. 下载并安装本地组件

1. 从 [GitHub Releases](https://github.com/stickfigure023/web-learning-downloader/releases/latest) 下载 **`WebLearning-Windows-x64.zip`**，把整个 ZIP 解压到以后会保留的位置。
2. 双击解压后的 `WebLearningSetup.exe`，点「安装或修复」。它为当前 Windows 帐户安装归档组件，无需管理员权限。

图形安装器当前为未签名构建，Windows 可能显示未知发布者。可以在发行页下载 `.sha256` 文件，并用 `Get-FileHash` 核对 ZIP 与发布者提供的 SHA-256。

## 2. 在 Chrome 加载扩展

1. 地址栏输入 `chrome://extensions`，打开右上角「开发者模式」。
2. 点「加载已解压的扩展程序」，选刚才解压包里的 **`extension` 文件夹**。它的下一层能看到 `manifest.json`。
3. 在 Chrome 右上角的拼图菜单里点「网络学堂资料同步」。出现「检查安装」时点「重新检测」。[Chrome 加载本地扩展说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## 3. 先只检查一门课

1. 在同一个 Chrome 用户资料中登录清华网络学堂。
2. 打开「资料目录与规则」，选学期和本机目录，点「读取目录和课程」。核对课程的归档位置，页面顶部会显示自动保存状态。
3. 切回「同步」，填写一门课程，点「仅检查」。这一步生成预览和报告。勾选一两份资料，再点「下载选中资料」，可以打开报告核对实际位置。

下图是使用模拟课程生成的预览。

![同步预览中可以勾选文件并核对预计存放位置](first-preview.png)

## 更新与排查

- **卡片版本没更新。** Chrome 会从卡片里显示的加载位置读取文件。把新版 `extension` 的文件复制到原有加载目录，再在卡片上点「重新加载」。新版本需要匹配的本地组件时，可运行最新版安装器。
- **安装组件后仍显示无法连接。** 确认安装和使用 Chrome 的 Windows 帐户相同，再重开扩展点「重新检测」。
- **有课程资料却没找到。** 确认课程勾选了「同步这门课」，再到本次报告核对日期、资料类型和大小等筛选结果。
- **不确定 ZIP 里哪个才是扩展。** Chrome 要选择包含 `manifest.json` 的 `extension` 文件夹。GitHub 自动生成的 `Source code` 文件主要用于开发。

更多操作见 [扩展使用指南](../extension/USER_GUIDE.md)。报告含有课程名和本地路径，反馈问题时可以先用模拟数据复现。
