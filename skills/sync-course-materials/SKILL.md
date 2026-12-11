---
name: sync-course-materials
description: 使用已配置的网络学堂本地工具下载、归档或检查清华课程资料，支持按课程、时间、资料类型和格式筛选。
---

# 同步课程资料

将本次要求传给 `sync_courses`。如「仅查抽代最近两周的作业题和答案」传 `courses: ["抽象代数"]`、`filter: {"period":"14","kinds":["题目","答案"]}`；只检查时使用 `mode: scan`。未指定的条件交给已确认的课程和全局设置。首次未配置时请在 Chrome 扩展中确认目录及规则。

收到任务 ID 后用 `sync_status` 查看完成结果。排队不代表已经下载。登录过期时提示用户在 Chrome 完成登录。待确认项目由扩展结果页集中选择。汇报实际归档路径及失败项，页面未显示作者时不猜测。

同步结束后，如果 `pending_items` 返回已授权 Agent 协助的新项目，按 `classify-course-materials` 处理有把握的项目，再汇报最终归档路径。只检查时不修改文件。
