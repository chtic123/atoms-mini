# SSE 生成与原地迭代

## 请求与事件

`POST /api/generate` 接受 JSON，前端通过 `fetch` 读取 `text/event-stream` 响应体。原生 `EventSource` 不支持提交本接口所需的 POST 请求体与 Turnstile token。

创建请求：`{ mode: "create", prompt, turnstileToken }`。
迭代请求：`{ mode: "modify", prompt, turnstileToken, currentSpec }`。

请求继续依次经过熔断与 Provider 可用性检查、Content-Type 和 20KB 体积校验、共享 Zod 请求校验、Turnstile 服务端验证、按 IP 限流，然后调用模型。流开始前的错误保留 JSON 和原有 HTTP 400/413/429/503 等状态码。流已开始后无法再更改 HTTP 状态，错误通过 `error` 事件的 `status`、`code` 和 `message` 返回。

每个事件的 `event` 与 JSON 数据中的 `type` 一致：

| 事件 | 数据 | 用途 |
| --- | --- | --- |
| `started` | `requestId` | 关联本次请求 |
| `progress` | `stage`, `message` | 已完成验证、开始生成、开始结构校验 |
| `delta` | `text` | 模型公开正文的真实增量 |
| `retry` | `text` | 一次重新生成得到的完整正文，与原正文分别保存 |
| `result` | `summary`, `appSpec` | 校验通过的最终说明与应用结构，终止成功流 |
| `error` | `code`, `message`, `status` | 失败并终止本次流 |

模型输出 `{ summary, appSpec }`；`summary` 是面向用户的结果说明。Provider 内部 reasoning 内容不转发、不存储。右侧思考区域来自服务端处理阶段摘要。兼容 Provider 返回直接 AppSpec 或非流式 JSON 时仍会校验结构；非流式上游的正文只会在其完成后到达。

Workers AI 的 JSON Mode [目前不支持流式输出](https://developers.cloudflare.com/workers-ai/features/json-mode/)，因此普通流式调用不设置 `response_format`，通过完整 JSON 示例与最终 Zod 校验约束格式。若正文 JSON 解析或结构校验失败，同一 SSE 请求发出 `retrying` 阶段，用原始需求和当前应用结构重新调用一次模型，不修补 JSON，也不向模型传入失败正文或校验错误。重试采用非流式调用：Workers AI 使用由 `ModelResultSchema` 自动导出的 JSON Schema，OpenAI 兼容 Provider 使用 JSON Mode。重新生成后再次执行完整校验，未通过时不应用结果。

原始正文保留在 `content`，重新生成的正文保留在 `retries`（最多一次），前端分别显示“模型正文”和“重新生成正文”。重试沿用同一个超时与取消信号，不重复 Turnstile 或限流检查，不无限重试。旧数据中的 `corrections` 和 `repairing` 阶段仍可读取，历史记录保持原样；新流程不再产生纠错记录。

每 10 秒发送 SSE 注释心跳。模型调用含全部正文读取受 5–90 秒超时约束；前端总连接超时 110 秒。停止或断开会取消上游流读取。客户端仅接受完整且经共享 Zod schema 校验的 `result`，缺少终止结果的流视为失败。分片解码支持 UTF-8、CRLF、跨网络块的 JSON、注释与多行 data。

## 工作台与持久化

提交创建请求时立即建立 `spec: null` 的待完成项目并进入三栏工作台。右侧记录关联具体项目与生成 ID，切换项目不会把后台结果写到其他应用。结构成功后替换待完成状态；重试同一待完成项目不会创建重复应用。

`Project.generations` 保存每次输入、模式、请求 ID、处理阶段、模型正文、说明、成功结构和终止状态。旧项目未包含 `generations` 时默认补空数组，不改变旧记录。仍使用单一 key `atoms-mini:v1:workspace` 与版本号 1，所有读写经过共享 Zod schema。

正文每 200ms 批量更新与保存，阶段及最终事件立即保存。页面离开时补存待处理分片。刷新恢复时，先前 `running` 记录标记为 `interrupted`，保留已接收内容，不自动重发模型请求。损坏的原始存储不覆盖，需先下载备份并手动重置。存储不足时显示保存失败。

## 数据迭代

迭代携带当前 AppSpec，成功时只更新目标项目的结构与处理记录，保留其 ID、创建需求及已有记录。相同 ID 的保留字段不得改变类型；服务端和客户端都执行该检查。新增字段填充默认值，旧记录值优先，移除字段的值仍保留在记录对象中。历史结构为快照，目前不提供回滚。

单项目最多 100 次 AI 处理记录，单次正文最多 64,000 字符；达到上限会明确提示，不静默裁剪旧应用或处理记录。

## 验证

`npm test` 覆盖真实分片传输、中文 UTF-8、截断和取消、最终结构校验、迭代字段类型约束、Turnstile/限流前置检查、超时事件，以及旧数据和中断记录恢复。`npm run build` 完成前后端 TypeScript 校验与生产构建。
