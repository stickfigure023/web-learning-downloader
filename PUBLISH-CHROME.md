# 发布到 Chrome 应用商店

这个工具分两件发布。Chrome 应用商店提供扩展，GitHub Releases 提供 Windows 本地归档组件。扩展使用当前 Chrome 中已经登录的清华网络学堂，安装器把归档组件注册到当前 Windows 帐户。

## 1. 创建商店草稿

1. 打开 [Chrome 开发者后台](https://chrome.google.com/webstore/devconsole)。用准备长期维护扩展的 Google 帐号完成开发者注册和一次性注册费，按后台提示完成帐号验证。[官方注册指南](https://developer.chrome.com/docs/webstore/register)
2. 点击「添加新商品」，上传 `dist/chrome-web-store.zip`。ZIP 根目录直接是 `manifest.json`。此时保存为草稿，从后台复制新分配的 32 字符扩展 ID。[官方上传指南](https://developer.chrome.com/docs/webstore/publish)
3. 发布同一个扩展的后续版本时，继续进入同一商品上传更新，并提高版本号。开发版的扩展 ID 通过源码中的开发公钥固定，商店 ID 以后台给出的值为准。[扩展 ID 说明](https://developer.chrome.com/docs/extensions/reference/manifest/key)

## 2. 构建与商店 ID 配套的安装器

1. 在 GitHub 建立项目仓库。将源代码及说明推送到仓库，包含 `PRIVACY.md`。构建产物放 Releases，`.pilot`、课程资料、SQLite 台账和帐号数据留在本机。
2. 在项目目录运行下方命令，把示例 ID 和仓库地址替换成实际值。安装器会精确允许开发扩展和这一个商店扩展与本机程序通信。若只需先创建草稿，可以先运行无参数构建。

```powershell
./build-windows.ps1 -StoreExtensionId 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' `
  -InstallerUrl 'https://github.com/OWNER/REPO/releases/latest'
```

3. 在 GitHub Releases 创建对应版本，上传 `dist/WebLearningSetup.exe`、`dist/WebLearningSetup.exe.sha256`。可同时提供 `web-learning-downloader-windows-x64.zip` 给开发版和使用 Agent 的用户。该安装器当前未做 Authenticode 签名，公开分发前可用发布者证书签名，并在签名后重新计算 SHA256。[Chrome 本机程序接入](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
4. 扩展 ZIP 里配置了安装包入口。若后台已上传同版本草稿并要求更高版本号，统一提高 `extension/manifest.json`、`host.py`、`plugin.json` 的版本号，再重跑构建。以后提交新版时用本步产生的扩展 ZIP，保持安装器与扩展版本一致。GitHub 最新发行页必须能找到同版本的安装器。

## 3. 填写商店资料

- 名称用「网络学堂资料同步」，类别可选效率工具。说明里明确仅支持 Windows 桌面 Chrome、需要清华网络学堂帐号和 Windows 本地归档组件，附 GitHub 安装器入口。写明为个人维护的第三方工具。
- 建议商店介绍为「使用已登录的清华网络学堂，预览课件、作业题、公开答案和公告附件，然后按本机课程目录下载归档。支持选择学期、筛选资料、重试失败项和查阅同步报告。」
- 列表需要 128×128 图标与实际界面截图。图标已随扩展 ZIP 提供，`dist/store-listing-1280x800.png` 可作预览页截图，使用模拟课程资料。补其他截图时，检查是否露出姓名、课件内容、私人目录和真实帐号信息。[商店图片要求](https://developer.chrome.com/docs/webstore/images)
- 隐私政策网址填 GitHub 上公开可访问的 `PRIVACY.md`。按实际处理的数据类型填写「隐私权规范」，课程页内容、下载元数据和本地路径都按实际用途披露。说明数据流向是 Chrome、本机归档组件和用户选定目录。[隐私表单说明](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

| Manifest 权限 | 可在审核表中说明的用途 |
| --- | --- |
| `https://learn.tsinghua.edu.cn/*` | 读取已登录的课程列表、资料列表及附件，并使用学校已有下载入口。 |
| `scripting` | 在学堂标签页读取可见课程资料信息，触发页面原有下载按钮。 |
| `downloads` | 下载用户选择的附件，核对 Chrome 下载状态，将完成的文件交给本机组件。 |
| `nativeMessaging` | 与 Windows 归档组件通信，让用户选择本机资料目录、校验和归档文件、读取本地报告。 |
| `storage` | 保存界面设置、表单草稿和本次检查状态。 |
| `alarms` | 保证可选的本机 Agent 任务队列能被 Chrome 领取。 |

## 4. 提交审核并试发

1. 审核说明附上兼容 Windows 安装器的公网链接、逐步操作、功能截图或视频。核心功能需要校园帐号才可验证，若审核要求测试凭据，使用学校允许提供的专用测试帐号或可核验的演示方案。个人帐号、密码、验证码或浏览器会话不放入提交材料。
2. 「分发」选「不公开列出」可先把商店链接交给同学试用。链接持有者都能安装，仍需学堂帐号才能访问自己的课程。「私有」可仅授予指定测试用户。这些方式都需要商店审核。[可见性与分发](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution)
3. 用一套干净的 Chrome 用户配置从商店安装，运行 GitHub 的安装器。在学堂登录后，从空目录跑通「读取目录和课程 → 预览 → 勾选下载 → 查看报告 → 再检查」。另用真实课程 ZIP 核对原包、解压位置和二次去重。请至少让一位初次使用者独立完成这套操作。
4. 测试无误后，再考虑在后台将可见性改为公开。在你的开发者帐号中提交并跟进审核。[发布操作](https://developer.chrome.com/docs/webstore/publish)
