$ErrorActionPreference = 'Stop'
$registry = 'Software\Google\Chrome\NativeMessagingHosts\edu.tsinghua.web_learning_downloader'
[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($registry,$false)
Write-Output '已解除本地程序注册。可以在 Chrome 扩展管理页移除此扩展。资料目录和历史记录仍保留。'
