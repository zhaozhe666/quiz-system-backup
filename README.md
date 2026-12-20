# 多课程刷题系统 + AI 刷题助手

本仓库是一个覆盖计算机网络、JavaWeb、编译原理、数据库系统、植物生理学等课程的刷题页面。本实现直接接入现有页面和题库，增加同源 Node.js 后端与 SQLite 持久化；不拆分演示站点，也不改动现有收藏/错题数据的 localStorage 键 `networkQuizSystem.v3`。

## 已有刷题功能保持不变

- 动态加载 JSON 题库；当前数据为 14 个题库、688 道题。支持多题库练习、练习 / 背题 / 考试、题卡跳题、随机题序和选项。
- 错题本、收藏夹、草稿和本机进度仍存于原来的浏览器本地存储，并提供兼容迁移与备份恢复。
- AI 显示偏好单独存储，不会随清空刷题记录一起删除。

## 判分、考试与学习记录

- 前端练习和服务端考试共用 `data/grading-rules.mjs`。选项答案按原始标签判分，多选按集合比较；填空答案不再按 `/`、`|`、反斜杠、分号或“或”拆分。少数题目的明确同义写法保存在题目 `acceptedAnswers`，审阅依据见 `docs/answer-grading.md`。
- 服务端 `question-banks.json`、浏览器 `question-banks.js` 和 `custom-banks` 中三个题库副本经回归测试保持一致；既有 SQL 题修订补丁可重复应用且不产生漂移。
- 进入考试先配置当前题库范围和题数；只有确认开始后才会创建服务端试卷。试卷和答案由服务端确认，刷新后在“考试”页显式恢复；可以结束未交卷考试，交卷后可重新组卷。
- 简答、分析、设计、论述、连线、判断改错与 SQL 题不混入自动正确率分母，练习中使用“已掌握 / 部分掌握 / 还需练习”自评。
- 错题/收藏可按课程查看；每题草稿和学习位置保存在原 `networkQuizSystem.v3` localStorage 键（内含 `schemaVersion: 4` 兼容升级）。可在“本机记录”导出 JSON 备份、预览合并/覆盖导入并跳过失效题目 ID。
- SQLite 首次启动会将旧考试表兼容迁移，增加 `ended_at` 并重建活动考试索引，不会删除已有考试记录。

## AI 助手

- 浮动入口、设置开关、桌面侧边面板 / 窄屏抽屉、当前题目标签、快捷提问、安全 Markdown、历史会话、手动新建会话、停止及失败重试。
- 服务端以 SQLite 保存访客、会话、题目快照、消息、生成任务和考试状态。页面重开时从当前浏览器 Cookie 恢复活动会话。历史列表和消息直接从服务器恢复，不依赖 localStorage 缓存。
- 不需要账号。服务端签发高熵匿名 Cookie，数据库只保留其 SHA-256 哈希。清除 Cookie 或站点数据、换浏览器配置文件后，不保证能找回旧记录；不提供跨设备同步。
- 切题只更新助手当前题标签，不触发新消息或新会话。每条提问和 AI 回答都绑定发问时固定的题目/选项/作答/模式快照。
- 会话不会因切题、切换练习/背题/考试、刷新或重做而自动创建。首次发送时才创建第一条会话；空白新会话只由用户主动点击“新建会话”创建，旧会话继续保留。
- 历史列表中的“本机隐藏”只会在当前浏览器隐藏该会话，隐藏状态保存在 localStorage；可从“已隐藏会话”恢复。此操作不调用服务端归档或删除接口，服务端会话及其全部消息均保留，清除浏览器站点数据后本机隐藏状态也会重置。
- OpenAI 兼容网关启用 `stream: true` 时，服务端通过 SSE 转发增量回答；若网关仅返回 JSON，则将完整答复作为可靠非流式结果交付，重复请求走服务端生成状态轮询。若 AI 网关超时或失败，用户提问仍保存在服务器，可以安全重试，不产生重复用户消息。
- `AI_MODE=mock` 提供本地可运行的确定性演示回答，不需要密钥；`AI_MODE=openai` 调用 OpenAI Chat Completions 兼容接口。

## 考试保护

- 进入考试时后端按服务端题库 ID 固化本轮试卷；考试答案与作答保存在服务端。刷新后可以恢复本轮考试和已同步作答。
- 考试进行中，前端隐藏/禁用助手的提问控件，后端对该匿名访客的所有 AI 新消息和重试强制返回 `423`；即使恶意客户端改成练习模式，也不会把未交卷题目、作答、答案或解析发送给模型。
- 交卷评分由服务端完成；只有数据库确认状态为 `submitted` 后，结果复盘中的助手请求才会采用服务端的考试题、作答、答案、判定和解析。
- 服务端内置题库来自 `data/question-banks.json`，考试上下文按 ID 从服务端数据重新构造，不信任客户端的“已交卷”标记或答案声明。

## 环境要求

- Node.js **22.5+**（使用内置 `node:sqlite`；已在 Node 24.15 实测）。不需要 `npm install` 或外部数据库。
- Windows、macOS 或 Linux 均可；SQLite 文件自动初始化。

## 本地启动

PowerShell：

```powershell
cd C:\path\to\quiz-system-backup
$env:AI_MODE = 'mock'
$env:APP_PORT = '3000'
node .\server.mjs
```

打开 <http://127.0.0.1:3000>。不要再用 `python -m http.server` 启动：该静态服务器无法提供匿名身份、考试安全或会话持久化 API。

默认 SQLite 数据库为 `data/runtime/ai-assistant.sqlite`（WAL 模式）。首次启动自动创建表和索引；目录可用 `DATA_DIR` 覆盖。SQLite 数据是服务端权威副本，`data/runtime/` 已加入 `.gitignore`。备份时先停止服务，再备份整个数据目录；不得把真实访客数据库提交到 Git。

## 配置真实 AI 服务

项目根目录的 .env 已预置你指定的 MaaS 地址 https://maas-api.antdigital.com/v1 和模型名 deepseek-v4.1-flash-1214。服务启动时会读取 .env；操作系统中已设置的环境变量优先。.env 已被 .gitignore 忽略，不会进入前端或仓库；.env.example 仅为无密钥模板。

目前本地 .env 保持 AI_MODE=mock 且 OPENAI_API_KEY 为空，所以页面可以直接运行 Mock 助手。启用真实 MaaS 前，请先在服务商管理端撤销刚才粘贴到聊天中的 API Key 并生成新 Key；不要把新 Key 发到聊天或写进 .env.example。然后只在本机编辑被忽略的 .env：将 AI_MODE 改为 openai，并将新 Key 填入 OPENAI_API_KEY，重启服务即可。也可通过仅服务端的环境变量配置这些值。

兼容接口请求 OPENAI_BASE_URL/chat/completions。若提供方支持 SSE，助手会显示增量回答；若仅返回 JSON，则安全降级为完整答复。密钥只从服务端读取，不进入浏览器 bundle、localStorage、接口响应或错误文本。OPENAI_MODEL 当前预置为 deepseek-v4.1-flash-1214。

### 生产部署

- 通过 HTTPS 反向代理访问应用，并在 Node 进程设置 `$env:NODE_ENV='production'`（Linux/macOS：`NODE_ENV=production`）；这会给两个 Cookie 加 `Secure`。
- 服务只监听 `127.0.0.1`，部署到反向代理后使用 `APP_HOST=127.0.0.1`。若确需局域网直连，明确设置 `APP_HOST=0.0.0.0` 并限制防火墙访问。
- 仅在确认使用可信反向代理、正确覆写 `X-Forwarded-Proto` 时，才设置 `QUIZ_TRUST_PROXY=1`。
- 建议为部署目录和 SQLite 目录设置仅服务账户可访问的文件权限，并定期做离线备份。

## 测试、语法检查

```powershell
npm run check
npm test
```

测试不依赖真实 AI 密钥或联网服务；会用临时 SQLite 数据库、真实 HTTP 请求和 stub AI provider 验证匿名 Cookie / CSRF、跨访客隔离和越权、考试 fail-closed 和服务端评分、不可变题目快照、幂等/并发发送、SSE 流式与非流式兼容、停止生成、失败安全重试、历史恢复及 SQLite 重启持久化。

## 重要安全/存储说明

- 没有账号、找回码或跨设备恢复机制；Cookie 丢失会创建一个全新的匿名身份。
- 访客身份 Cookie 为 `HttpOnly; SameSite=Lax`，CSRF Cookie 为 `SameSite=Strict`；生产 HTTPS 加 `Secure`。写 API 同时要求 CSRF Header 和同源 Origin 校验，不启用宽松 CORS。
- 每条 API 都从 Cookie 解析访客，并按访客 + 会话 ID 查询；替换会话 ID 不会读取其他访客的数据。
- 服务不自动过期或删除历史会话，不提供永久删除操作；客户端“本机隐藏”仅隐藏本机历史，不改变服务端记录，归档只改变展示状态。
- 服务端不记录聊天正文、匿名 Cookie 或 AI Key。AI 内容仅发给配置的 AI 网关。
- 当前项目原有访问密码仍是静态前端教学门禁，不作为 AI 后端身份认证；AI API 的授权仅依赖服务端匿名 Cookie。
