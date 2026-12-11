# 维护者发布手册

## 把发布任务收紧为可验收的要求

从源码、实际 Windows 安装器、Chrome manifest 和现有集成测试出发。比较拆分下载和单包两条路线，在独立目录检验用户拿到的 ZIP 结构、扩展 ID 与组件版本。选择步骤更少、配对关系更清楚的路线。把安装教程放在 Releases 和 README 都可直接找到的位置。验收以干净目录的可执行包测试、真实浏览器操作或初次试用者的结果为准。

| 路线 | 下载入口 | 安装与证据 |
| --- | --- | --- |
| GitHub 上分开取组件和扩展 | 两个文件 | 需要辨认两个产物，并保证扩展与组件配套。 |
| GitHub 上下载完整 Windows ZIP | 一个文件 | 解压后可同时找到图形安装器和 `extension`，可以在解压目录里验证配套性。 |
| Chrome 应用商店加本地组件 | 两个平台 | Chrome 扩展由商店安装，需取得商店分配的 ID、构建配套组件并提交审核。 |

首次 GitHub 发布采用完整 Windows ZIP。商店上线时机、源码许可等由维护者决定。商店流程见 [Chrome 发布指南](../PUBLISH-CHROME.md)。

## 构建及验收

1. 同步更新 `extension/manifest.json`、`host.py`、`plugin.json` 的版本。运行 `build-windows.ps1`。其中 `dist/WebLearning-Windows-x64.zip` 是面向同学的安装包。
2. 检查 ZIP 内包含 `WebLearningSetup.exe`、`extension/manifest.json`、`START-HERE.txt` 和第三方许可文件。检查项目提交和 ZIP 文件清单，排除帐号、私钥、课件、本地规则库、同步日志及试跑目录。
3. 在临时目录解压，验证随附安装器的版本、Native Messaging 扩展 ID 和空状态启动。运行 Python 单元测试及使用打包版组件的 Node 流程测试。
4. 对公开发布做一次干净 Chrome 试用。按教程安装、登录学堂、只检查一门课、下载一个小文件，再核对日志和二次去重。模拟学堂测试与真人试用分别记录。
5. 在 GitHub Releases 用与构建一致的 `v<版本>` 建立发布，上传 `WebLearning-Windows-x64.zip` 与其 `.sha256`。确认 README 下载链接、教程和隐私政策可访问。[GitHub Releases 官方文档](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
