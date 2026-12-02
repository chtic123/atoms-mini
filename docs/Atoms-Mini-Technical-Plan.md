# Atoms Mini 技术方案

实现更新（2026-12-02）：已接入 POST SSE、三栏工作台、原地迭代和 AI 历史持久化。下文保留初版设计背景，当前接口与存储协议以 [SSE 生成与迭代](./SSE-Generation.md) 为准。

- 版本：MVP / Cloudflare 部署方案
- 日期：2026-12-01
- 关联需求：[Atoms Mini PRD](https://my.feishu.cn/wiki/Y4tawb8jci7r90kHfbEcM7mJnbh)

## 1. 方案目标

按 PRD 在 48 小时内交付可演示的 MVP，优先实现完整核心闭环：

> 描述需求 → 生成应用结构 → 可交互预览 → 新增/编辑/删除数据 → 刷新后恢复

工程方向是前后端一体化：前端和 API 放在同一代码仓库、同一 Cloudflare Worker 项目和同一域名下。Cloudflare 免费产品优先；模型提供方可以通过配置切换；模型密钥只保存在云端 Worker Secret 中。

## 2. 关键技术决策

1. 前端使用 React、TypeScript 和 Vite。
2. 后端使用 Cloudflare Worker，API 路由使用 Hono。
3. 前端静态资源通过 Cloudflare Workers Assets 提供；API 路由为同源的 /api/*。
4. 使用 Cloudflare Vite 插件和 Wrangler 进行本地开发、预览与部署。
5. AppSpec 和用户记录按 PRD 保存在浏览器 localStorage，不在首版引入账号或云端应用数据。
6. 模型请求由 Worker 代理；前端不持有模型 API Key。
7. 模型只生成受约束的 JSON AppSpec，不执行任意模型生成代码。
8. 实现 Provider Adapter 层，首版支持 Cloudflare Workers AI 和 OpenAI 兼容 API。
9. 对公开生成 API 加 Turnstile 服务端校验和 Worker Rate Limiting。

Cloudflare 官方 React + Vite 方案支持在同一项目中部署 React 前端和 API Worker，并可部署到 workers.dev 子域名。[React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)

## 3. 系统结构

    访客浏览器
      ├─ React SPA：需求输入、生成状态、预览、CRUD、搜索/筛选
      ├─ localStorage：AppSpec、记录、当前项目
      └─ POST /api/generate
           └─ Cloudflare Worker / Hono
                ├─ 输入校验与错误处理
                ├─ Turnstile Siteverify
                ├─ Rate Limiting
                ├─ Provider Adapter
                │    ├─ Workers AI
                │    └─ OpenAI-compatible API
                ├─ Cloudflare Worker Secrets：API Key、Turnstile Secret
                └─ Zod AppSpec 校验 → 返回 JSON

浏览器和 Worker 同源交互，避免额外配置跨域。Worker 负责生成和 schema 校验；应用的记录增删改查在浏览器执行并写入 localStorage。

## 4. 技术栈

| 层 | 技术 | 用途 |
|---|---|---|
| 前端 | React + TypeScript + Vite | 首页、工作台和应用预览 |
| Cloudflare 本地开发 | @cloudflare/vite-plugin + Wrangler | 本地 Worker Runtime、预览、部署 |
| API | Hono | Worker API 路由、中间件和错误处理 |
| 数据校验 | Zod | 前后端共享 AppSpec 类型与验证规则 |
| 前端状态 | React state / Context | MVP 状态管理 |
| 用户数据 | localStorage | 保存应用定义和应用记录 |
| 反机器人 | Cloudflare Turnstile | 生成 API 的人机校验 |
| 限流 | Workers Rate Limiting binding | 控制生成 API 的请求速率 |

首版不需要 ORM、状态管理框架、用户认证 SDK、D1、KV 或 R2。

## 5. 前端与应用状态

### 5.1 页面

- 首页：产品说明、需求输入框、示例需求、生成按钮。
- 工作台：原始需求、生成状态和应用预览。
- 预览区：应用标题、可选摘要、搜索/筛选、记录列表和新增/编辑表单。

### 5.2 AppSpec

建议共享 schema 至少定义：

- appId、schemaVersion、title、description。
- fields：稳定 ID、label、type、required、options。
- view：listFields、searchFields、filterFields、defaultSort。

首版字段类型限定为 text、number、date、select、boolean。可以额外限制字段数量、字段标签长度和 select 选项数量，避免模型生成过大的或难以渲染的 UI。

### 5.3 本地持久化

Workspace 保存：

- 多个项目的 AppSpec。
- 每个项目的 Records。
- 当前选中的项目 ID。
- schema 版本和最后保存时间。

推荐使用一个版本化的 localStorage key，例如 atoms-mini:v1:workspace。首次启动提供内存中的示例数据或空状态；所有应用数据在本地浏览器持久化。用户关闭浏览器或更换设备不会同步数据，界面需明确说明这一点。

P1 自然语言修改只发送当前 AppSpec 和修改要求，不将用户 Records 发送给模型。新 schema 返回后，客户端按稳定字段 ID 合并兼容数据；无法兼容的字段保留为旧值或提示用户处理。

## 6. Worker API

### 6.1 端点

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /api/health | 返回服务是否可用，不返回密钥或供应商凭证 |
| POST | /api/generate | 创建 AppSpec；P1 可接受 currentSpec 做修改 |

### 6.2 请求示例

    {
      "mode": "create",
      "prompt": "做一个任务清单，包含名称、截止日期、优先级和完成状态",
      "turnstileToken": "..."
    }

P1 修改请求可追加 currentSpec。不要发送用户记录。

### 6.3 成功响应示例

    {
      "requestId": "uuid",
      "appSpec": {
        "schemaVersion": 1,
        "title": "任务清单",
        "description": "管理待办任务",
        "fields": [],
        "view": {
          "searchFields": [],
          "filterFields": [],
          "defaultSort": null
        }
      }
    }

### 6.4 处理顺序

1. 校验 method、Content-Type、请求体大小和 prompt 长度。
2. 校验 Turnstile token。
3. 调用生成 API 的限流 binding。
4. 按 AI_PROVIDER 选择 Provider Adapter。
5. 请求模型生成 JSON 应用结构。
6. 解析返回值并用 Zod AppSpec schema 校验。
7. 只返回校验后的应用结构和 requestId。

建议错误码：400 输入无效，413 请求过大，429 超出限流，502 上游模型错误或结果无效，503 模型配置缺失，504 调用超时。错误响应使用用户能理解的文案；不返回上游原始错误、密钥或完整堆栈。

## 7. 模型 Provider 与配置

### 7.1 Adapter 结构

Worker 内部通过统一接口隔离模型差异：

    interface ModelProvider {
      generateAppSpec(input: {
        prompt: string;
        currentSpec?: AppSpec;
      }): Promise<unknown>;
    }

Provider Adapter 只负责构造请求、调用上游和解析供应商响应。所有 Adapter 的输出都必须经过同一个 AppSpec schema 校验。提示词要求只输出 JSON；不依赖特定供应商的返回文本格式。

### 7.2 环境配置

非敏感配置放在 Cloudflare Worker Variables：

- AI_PROVIDER：workers-ai 或 openai-compatible。
- AI_MODEL：当前模型 ID。
- AI_BASE_URL：外部兼容 API 的固定基础地址。
- AI_TIMEOUT_MS、AI_MAX_OUTPUT_TOKENS：请求限制。

敏感配置放在 Cloudflare Worker Secrets：

- AI_API_KEY：外部模型的 API Key。
- TURNSTILE_SECRET_KEY：Turnstile 服务端密钥。

配置由项目维护者在 Cloudflare Dashboard 或 Wrangler 中更新。公开 Demo 不提供修改全局 Provider/Key 的用户设置页。若未来需要站内配置管理，应先增加管理员身份验证与权限边界。

Cloudflare Worker Secrets 是加密绑定，可通过 Worker 的 env 参数在服务端读取；Cloudflare 文档明确要求敏感信息使用 Secrets，而不是普通环境变量。[Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)、[环境变量与 Secrets](https://developers.cloudflare.com/workers/configuration/environment-variables/)

### 7.3 本地开发与部署密钥

- 本地用 .dev.vars 保存开发用值，并加入 .gitignore。
- 生产环境用 Cloudflare Worker Secrets 设置生产值。
- 不把密钥写入 wrangler.jsonc 的普通 vars，不进入前端代码、源码仓库或日志。
- 若使用自动化 CI/CD，Cloudflare 部署 Token 单独保存为 CI 平台的 Secret，并限制最小权限；初版也可由维护者在本机通过 Wrangler 登录后手动部署。

## 8. Cloudflare 免费产品规划

| 产品 | 用途 | 当前额度/限制 |
|---|---|---|
| Workers Static Assets | 提供前端构建产物 | 静态资源请求免费且不限量。[静态资源计费说明](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| Workers Free | 运行 API Worker | 每日 100,000 个 Worker 请求；每次调用 CPU 上限 10ms。[Workers 定价](https://developers.cloudflare.com/workers/platform/pricing/) |
| workers.dev | 提供在线 Demo 地址 | 可作为首版公开访问地址；自定义域名另行考虑。[React + Vite 部署说明](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/) |
| Workers AI | 可选模型 Provider | 每日 10,000 Neurons 免费额度；超出需 Workers Paid，部分模型需付费方式。模型可用范围需要部署前确认。[Workers AI 定价](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Turnstile | 防止自动化滥用 | 提供 Free 计划；必须在 Worker 端调用 Siteverify。[Turnstile 计划](https://developers.cloudflare.com/turnstile/plans/)、[服务端校验](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) |
| Workers Rate Limiting | 对生成 API 做频率控制 | 计数按 Cloudflare location 近似处理，不是严格全球限额。[Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) |

外部模型供应商的推理费用不包含在 Cloudflare 免费基础设施额度中。公开接口使用共享模型凭证时，应设置供应商侧预算或账单告警；Worker 限流主要用于减少滥用，不构成严格的全球总额上限。

### D1 的后续使用条件

只有在增加账号、云端保存应用、跨设备访问或多人协作时才引入 D1。当前 Workers Free 下 D1 包含每天 500 万行读取、10 万行写入及 5GB 总存储；达到每日限制后查询会失败直到额度重置。[D1 Pricing](https://developers.cloudflare.com/workers/platform/pricing/)、[D1 FAQ](https://developers.cloudflare.com/d1/reference/faq/)

## 9. 安全、可靠性与隐私

- Turnstile token 必须由 Worker 调 Siteverify 校验；仅加载前端 widget 不构成保护。[Turnstile Server-side Validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- Rate Limiting binding 适合生成接口的粗粒度限流，但 Cloudflare 文档说明其按位置近似计数，请求可能超过配置值。[Rate Limiting Accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- Provider base URL 由部署配置提供，不接受用户提交的任意目标地址。
- 模型输出只当作不可信 JSON；schema 验证后再渲染，不插入任意 HTML，不执行脚本。
- 限制输入长度、输出 Token、字段和选项数量。
- 超时、无效 JSON、上游 429/5xx 和 Worker Secret 缺失均返回明确错误。
- 日志仅记录 requestId、Provider/Model 标识、耗时和错误类别；不记录 API Key、完整 prompt 和完整模型输出。
- 用户应用记录保留在浏览器；模型修改功能不发送这些记录。

## 10. 建议代码目录

    atoms-mini/
    ├── src/
    │   ├── pages/
    │   ├── features/
    │   │   ├── generator/
    │   │   └── preview/
    │   ├── storage/
    │   └── api/
    ├── worker/
    │   ├── index.ts
    │   ├── routes/generate.ts
    │   ├── providers/
    │   │   ├── index.ts
    │   │   ├── workers-ai.ts
    │   │   └── openai-compatible.ts
    │   └── middleware/
    │       ├── turnstile.ts
    │       ├── rate-limit.ts
    │       └── errors.ts
    ├── shared/
    │   └── app-spec.ts
    ├── vite.config.ts
    ├── wrangler.jsonc
    └── README.md

## 11. 从零开始的实施步骤

1. 初始化 React + TypeScript + Vite 项目。
2. 安装 Cloudflare Vite 插件、Wrangler、Hono 和 Zod。
3. 配置 Worker 入口、SPA 静态资源路由和 /api/* Worker 路由。
4. 建立共享 AppSpec schema 和简单 /api/health 端点。
5. 搭建首页和工作台布局。
6. 实现生成 API、Provider Adapter、Workers AI 接入和 OpenAI-compatible Adapter。
7. 在 Cloudflare 设置生产 Secret；本地使用未提交的 .dev.vars。
8. 实现受控预览渲染、CRUD、搜索和筛选。
9. 实现 Workspace 的 localStorage 保存、恢复和结构版本字段。
10. 加入 Turnstile、限流、错误态和窄屏布局。
11. 使用 Wrangler 本地预览，再部署到 workers.dev。
12. 更新 README 和演示脚本，确认密钥未进入 Git 或前端构建产物。

Cloudflare 文档提供 React + Vite 项目在 Workers Runtime 本地运行、构建预览和部署的步骤；SPA 项目可配置 not_found_handling 为 single-page-application。[React + Vite 指南](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)、[SPA 配置](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)

## 12. 48 小时内的优先级

建议按 PRD 约 7 小时开发投入安排：

| 顺序 | 工作项 | 估时 |
|---|---|---:|
| 1 | 项目初始化、Worker 入口和首次部署 | 0.5 小时 |
| 2 | 首页、工作台和受控 AppSpec schema | 1 小时 |
| 3 | Provider Adapter、模型调用、输出校验 | 1.5 小时 |
| 4 | Renderer、CRUD、搜索/筛选 | 1.5 小时 |
| 5 | localStorage 保存与恢复 | 0.5 小时 |
| 6 | Turnstile、限流、错误处理和部署修复 | 1 小时 |
| 7 | README、演示脚本和提交链接 | 1 小时 |

自然语言继续修改列为 P1；只有 P0 核心流程稳定后再开始。

## 13. 发布验收路径

- 首页公开可访问，无需登录。
- 输入任务清单需求并获得结构正确的预览。
- 可以新增任务、编辑内容、标记完成和删除任务。
- 搜索和状态筛选结果正确。
- 刷新后应用结构和记录恢复。
- 模型密钥只存在于 Cloudflare Worker Secret，未进入前端和 Git。
- Turnstile 校验失败时 Worker 拒绝生成请求；模型超时或响应格式错误时页面允许重试。
- workers.dev 链接、GitHub 仓库和 README 可供评审访问。
