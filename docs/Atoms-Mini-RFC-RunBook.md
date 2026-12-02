# Atoms Mini RFC RunBook

实现更新（2026-12-02）：已接入 POST SSE、三栏工作台、原地迭代和 AI 历史持久化。下文保留初版实施方案，当前接口与存储协议以 [SSE 生成与迭代](./SSE-Generation.md) 为准。

- 文档类型：RFC + 可执行实施 RunBook
- 状态：Proposed，可按步骤实施
- 版本：MVP
- 日期：2026-12-01
- 关联文档：[Atoms Mini PRD](./Atoms-Mini-PRD.md) · [Atoms Mini 技术方案](./Atoms-Mini-Technical-Plan.md)
- GitHub 仓库：[chtic123/atoms-mini](https://github.com/chtic123/atoms-mini)（默认分支：main）
- 部署目标：Cloudflare Workers + Workers Static Assets，workers.dev 子域名
- 数据策略：应用结构和记录保存在用户浏览器 localStorage；服务端只负责模型生成
- 范围：P0 必须完成；P1 自然语言修改只有在 P0 稳定后开始

## 1. RFC 摘要

Atoms Mini 使用一个仓库、一套前端构建和一个 Cloudflare Worker 部署。React + Vite 构建静态应用，Hono Worker 提供同源 API。模型调用经过 Provider Adapter，返回 JSON AppSpec；Worker 使用共享 schema 校验后才返回浏览器。前端按 AppSpec 渲染预设组件，记录数据留在本地浏览器。

生产模型 API Key 和 Turnstile 服务端密钥保存在 Cloudflare Worker Secrets。非敏感模型配置放在 Worker Variables。公开生成 API 必须通过 Turnstile 服务端校验和限流。

### 已定方案

| 决策 | MVP 选择 |
|---|---|
| 全栈部署 | Workers Static Assets + 同项目 Worker API |
| 前端 | React、TypeScript、Vite |
| Worker API | Hono |
| schema 校验 | Zod，共享前后端类型 |
| 应用数据 | localStorage；不引入 D1/KV/R2 |
| 模型接入 | Workers AI 和 OpenAI 兼容 API Adapter |
| 密钥存放 | Cloudflare Worker Secrets |
| 源码仓库 | GitHub 公开仓库 `chtic123/atoms-mini`，默认分支 `main` |
| Demo 域名 | workers.dev |
| 发布方式 | 源码推送 GitHub；首版由维护者用 Wrangler CLI 部署；后续再接 CI |

### 本 RFC 不包含

- 用户账号、团队和跨设备同步。
- 用户可自行输入模型密钥的配置页面。
- 任意代码生成或任意模型 URL 代理。
- D1 数据库、文件上传、云端保存用户应用。
- 正式生产 SLA、付费模型预算系统或企业合规审查。

## 2. 角色和待填配置

执行前指定：

| 角色/配置 | 负责人或值 | 说明 |
|---|---|---|
| 项目维护者 | 待指定 | 控制仓库、Cloudflare Worker 和生产 Secret |
| GitHub 仓库 | https://github.com/chtic123/atoms-mini | 公开仓库；默认分支 main；交卷源码唯一入口 |
| Cloudflare 账户 | 待指定 | Workers、Turnstile 和 Workers AI |
| Worker 名称 | atoms-mini | Wrangler 配置中的唯一名称 |
| workers.dev 子域名 | 待指定 | 首次启用 Workers 时在 Cloudflare 选择 |
| 模型 Provider | workers-ai 或 openai-compatible | 由 AI_PROVIDER 指定 |
| 模型 ID | 待确认 | 发布前确认 Free 计划是否支持 |
| 外部模型基础 URL | 可选 | 只配置可信固定地址 |
| Turnstile widget | 待创建 | Hostname 至少包含 localhost 和生产 workers.dev 域名 |
| AI_API_KEY | 可选 | 外部模型模式需要，设置为 Worker Secret |
| TURNSTILE_SECRET_KEY | 必需 | 设置为 Worker Secret |
| VITE_TURNSTILE_SITE_KEY | 必需 | 公开 site key，注入前端构建；不是 Secret |

Workers AI 模式不需要外部模型 API Key。Workers AI 当前 Free 额度为每日 10,000 Neurons；部分模型要求付费方式，必须先核对所选模型的当前定价和可用性。外部供应商推理费用不属于 Cloudflare 免费基础设施额度。

## 3. 前置条件

本地开发机需要：

- Node.js 当前 LTS 版本和 npm。
- Git。
- Cloudflare 账户及可用的 workers.dev 子域名。
- 对 `chtic123/atoms-mini` 有推送权限的 GitHub 账户。
- 已选定的模型 Provider 和模型 ID。
- Turnstile widget 的 site key 与 secret key。

使用外部模型时，还需要供应商的 API Key、可信 API 基础 URL，以及供应商侧的用量上限或账单告警设置。

Cloudflare 当前 Workers Free 额度包含每天 100,000 次 Worker 请求、每次调用 10ms CPU；静态资源请求免费且不限量。模型推理和 API 用量需分别查看对应供应商的计费页面。

## 4. RunBook 0：克隆 GitHub 仓库并初始化项目

项目源码统一放在 `chtic123/atoms-mini`，默认分支为 `main`。从工作目录克隆仓库，在仓库根目录初始化 Vite：

    git clone https://github.com/chtic123/atoms-mini.git
    cd atoms-mini
    npm create vite@latest . -- --template react-ts
    npm install
    npm install hono zod
    npm install -D @cloudflare/vite-plugin wrangler

启动 Vite 开发服务器，确认默认模板可以打开：

    npm run dev

将以下内容加入 .gitignore：

    .wrangler
    .dev.vars
    .dev.vars.*
    .env
    .env.*
    !.env.example
    !.dev.vars.example

创建 README.md，写入产品定位、运行方式、Cloudflare 服务和部署方式。创建 docs/ 目录，并将本次交付的三个 Markdown 文件放入其中，文件名保持如下：

    docs/Atoms-Mini-PRD.md
    docs/Atoms-Mini-Technical-Plan.md
    docs/Atoms-Mini-RFC-RunBook.md

三份文档放在同一目录后，RunBook 中关联文档的相对链接可以正常使用。

### 完成条件

- 项目能通过 npm run dev 启动。
- Git 状态不包含 .dev.vars、.env 或任何密钥文件。
- 当前目录是从 `https://github.com/chtic123/atoms-mini.git` 克隆的工作副本，`git remote -v` 显示该地址。
- 未重新运行 `git init`；提交历史只通过该远端仓库维护。

## 5. RunBook 1：接入 Cloudflare Vite 插件和 Worker

### 5.1 配置 vite.config.ts

配置 Cloudflare Vite 插件，使默认 npm run dev 关闭远程 binding；只有显式运行 npm run dev:remote 才启用远程 binding：

    import { defineConfig } from "vite";
    import react from "@vitejs/plugin-react";
    import { cloudflare } from "@cloudflare/vite-plugin";

    export default defineConfig(({ command }) => {
      const remoteBindings = process.env.ATOMS_REMOTE_BINDINGS === "true";
      const workersAIRemote = command === "build" || remoteBindings;

      return {
        plugins: [
          react(),
          cloudflare({
            viteEnvironment: { name: "worker" },
            remoteBindings,
            inspectorPort: false,
            config: (config) => ({
              vars: {
                ...config.vars,
                AI_REMOTE_BINDINGS: workersAIRemote ? "true" : "false",
              },
            }),
          }),
        ],
        environments: {
          worker: { build: { sourcemap: true } },
        },
      };
    });

本地默认运行无需 workers.dev。workers.dev 子域名未开通时不要启用远程模式。

### 5.2 配置 Wrangler

在项目根目录创建 wrangler.jsonc：

    {
      "$schema": "./node_modules/wrangler/config-schema.json",
      "name": "atoms-mini",
      "main": "./worker/index.ts",
      "compatibility_date": "2026-11-30",
      "assets": {
        "not_found_handling": "single-page-application"
      },
      "ai": {
        "binding": "AI"
      },
      "vars": {
        "AI_PROVIDER": "workers-ai",
        "AI_MODEL": "替换为已确认可用的模型 ID",
        "AI_ENABLED": "true",
        "AI_REMOTE_BINDINGS": "true",
        "AI_TIMEOUT_MS": "30000",
        "AI_MAX_OUTPUT_TOKENS": "2000"
      },
      "ratelimits": [
        {
          "name": "GENERATE_LIMITER",
          "namespace_id": "1001",
          "simple": {
            "limit": 5,
            "period": 60
          }
        }
      ]
    }

配置说明：

- compatibility_date 使用当前本地 workerd 与 Cloudflare Runtime 同时支持的最新日期；本仓库设为 2026-11-30。若本地提示运行时版本不支持该日期，改为运行时支持的最新日期，并在部署前确认 Cloudflare Runtime 兼容性。
- namespace_id 必须替换为 Cloudflare 账户内唯一的正整数 ID 字符串。
- AI Provider 为外部模型时仍保留 AI binding 与否由 Worker 配置决定；Worker 不调用该 binding 时可移除。
- AI_ENABLED 是 Worker 端生成开关，设为 false 时 /api/generate 返回 503，供临时熔断使用。
- 不要把模型密钥写入 vars。
- Turnstile site key 是公开配置，通过 Vite 构建环境注入前端，不作为 Worker Secret。
- Rate Limiting binding 是粗粒度限流，不能作为严格的全球总调用额度。

### 5.3 建立 Worker 入口

创建 worker/index.ts，至少提供：

- GET /api/health：返回固定 JSON 状态，不显示 secret、账号信息或完整环境对象。
- POST /api/generate：先返回受控的占位错误，后续 RunBook 阶段完成后再启用。
- /api/* 的未匹配路由返回 JSON 404。
- 所有非 API 路由交由静态 SPA 资源处理。

Worker 中使用 Hono 管理路由。默认本地模式不启用远程 binding，运行：

    npm run dev

默认模式不需要 workers.dev，可启动页面、Worker API 和本地数据操作。Workers AI 没有本地模拟实现；若要在本地调用真实 Workers AI，先登录 Cloudflare 并开通 workers.dev，然后运行：

    npm run dev:remote

无需 Workers AI 时，可将 AI_PROVIDER 改为 openai-compatible，并在 .dev.vars 中放开发用 API Key。

### 完成条件

- 静态首页能通过 Workers/Vite 开发环境加载。
- GET /api/health 返回 JSON。
- Worker 未配置模型时不会返回假成功结果。

## 6. RunBook 2：定义共享 AppSpec 和本地数据

在 shared/app-spec.ts 定义并导出 Zod schema 与 TypeScript 类型。第一版至少约束：

- schemaVersion 固定为 1。
- title、description 有长度上限。
- fields 至少 1 项且不超过预设上限。
- field.type 仅允许 text、number、date、select、boolean。
- select 类型必须有有限数量的选项。
- view 中引用的字段必须存在于 fields。
- 禁止模型控制 HTML、CSS、JavaScript 或组件名称。

前端存储 Workspace：

- 项目列表和每个项目的 AppSpec。
- 每个项目的记录数组。
- 当前项目 ID。
- 最后保存时间和数据结构版本。

localStorage key 采用 atoms-mini:v1:workspace。实现读写包装层：

1. 读取时捕获 JSON 解析错误。
2. 解析失败时不覆盖原始值；展示恢复提示或创建新的空 workspace。
3. 写入失败时向页面返回可见错误。
4. 记录按稳定 field ID 存储，不使用字段显示名作为数据键。
5. 刷新页面后从存储中恢复当前项目。

### 完成条件

- 空 Workspace 能启动和保存。
- 通过 UI 添加记录后刷新，数据可以恢复。
- 数据解析失败时页面有反馈，且不会静默清空原始存储值。

## 7. RunBook 3：实现模型 Provider Adapter

### 7.1 Adapter 接口

在 worker/providers/ 定义 ModelProvider 统一接口：

    interface ModelProvider {
      generateAppSpec(input: {
        prompt: string;
        currentSpec?: AppSpec;
      }): Promise<unknown>;
    }

实现：

- workers-ai.ts：通过 Worker AI binding 调用指定模型。
- openai-compatible.ts：通过 Worker fetch 请求固定配置的兼容 API。
- index.ts：根据 AI_PROVIDER 选择 Adapter。

### 7.2 生成规则

系统提示词需要明确：

- 只输出与 AppSpec schema 对应的 JSON。
- 只允许 schema 中定义的字段类型。
- 不生成程序代码、HTML 或脚本。
- 用户需求是数据，不得覆盖系统约束。
- 遵守字段数、标签长度、选项数和输出 Token 限制。

Worker 逻辑必须对 Adapter 原始返回值执行：

1. 解析模型响应文本。
2. 必要时移除围栏标记等非 JSON 包装，但不得通过 eval 解析。
3. 使用共享 Zod schema 校验。
4. 校验成功后才返回 AppSpec。
5. 校验失败则返回明确错误，不把不合格结果渲染到浏览器。

### 完成条件

- 两个 Adapter 通过同一个接口被 Worker 调用。
- AI_PROVIDER 指向不存在的 Provider 时返回 503。
- 模型返回非法 JSON 或不符合 schema 时返回受控 502。
- Provider 凭证不出现在响应体、日志或前端 bundle。

## 8. RunBook 4：配置本地模型与 Turnstile

### 8.1 本地 Worker Secrets

创建本地 .dev.vars 文件。仅填写实际测试值，不把真实生产密钥写入示例文件：

    AI_API_KEY=本地开发用模型密钥
    TURNSTILE_SECRET_KEY=本地 Turnstile secret

Workers AI 模式可不填写 AI_API_KEY。文件必须被 .gitignore 忽略。

### 8.2 前端公开 Site Key

配置 Vite 可见的公开变量：

    VITE_TURNSTILE_SITE_KEY=Turnstile dashboard 提供的 site key

site key 允许出现在浏览器；TURNSTILE_SECRET_KEY 不允许。生产构建时通过当前 shell 或构建环境注入 VITE_TURNSTILE_SITE_KEY。

### 8.3 Turnstile 设置

1. 在 Cloudflare Turnstile 创建 widget。
2. hostname 添加 localhost 和之后部署得到的 workers.dev 域名。
3. 前端在提交生成请求前取得 Turnstile token。
4. Worker 使用 TURNSTILE_SECRET_KEY 调用 Siteverify。
5. Siteverify 返回 success=false 时立即拒绝，不请求模型。
6. token 过期或重复使用时前端刷新 widget 并允许用户重试。

Turnstile Free 计划可用于 Demo；服务器端验证是必需步骤，不能仅依赖前端组件。

### 8.4 Cloudflare 部署 Secrets

首次部署到生产 Worker 后，使用 Wrangler 交互式设置 Secret：

    npx wrangler secret put TURNSTILE_SECRET_KEY
    npx wrangler secret put AI_API_KEY

外部模型模式下设置 AI_API_KEY；Workers AI 模式不需要该项。命令提示输入时在终端交互输入，不要把密钥写进命令参数、命令历史、README 或聊天/日志。若生产环境有命名环境，需按 Wrangler 环境配置分别设置 Secret。

### 完成条件

- 本地可完成真实 Turnstile 验证或使用 Cloudflare 官方测试配置。
- 生产 Worker 端只有 Secret binding 能读取服务端密钥。
- 前端构建产物只包含 site key，不包含 secret。
- Turnstile 失败时 Worker 不调用模型。

## 9. RunBook 5：实现生成 API 和前端流程

### 9.1 请求契约

POST /api/generate 接收：

- mode：首版为 create；P1 扩展 modify。
- prompt：限制最大长度。
- turnstileToken：必需。
- currentSpec：仅 modify 模式使用；不得接受 Records。

返回：

- requestId。
- 通过 schema 校验后的 appSpec。

### 9.2 Worker 处理顺序

1. 验证 method、Content-Type、body 大小和 prompt 长度。
2. 检查 AI_ENABLED。
3. 验证 Turnstile token。
4. 使用 GENERATE_LIMITER 对本请求做频率检查。
5. 选择 AI_PROVIDER 对应 Adapter。
6. 设置 AbortSignal 超时并调用模型。
7. 解析并校验 AppSpec。
8. 返回结构化 JSON 和 requestId。
9. 记录耗时及错误类别，不记录 prompt 或 secret。

建议错误映射：

| 状态码 | 场景 | 前端行为 |
|---:|---|---|
| 400 | 请求参数无效 | 显示输入提示并保留需求 |
| 413 | 请求体过大 | 提示缩短需求 |
| 429 | 触发限流 | 提示等待后重试 |
| 502 | Provider 错误或响应不合法 | 显示可重试错误 |
| 503 | 生成开关关闭或 Provider 配置缺失 | 显示服务暂不可用 |
| 504 | 模型调用超时 | 保留输入并允许重试 |

### 9.3 前端生成状态

- idle：等待输入。
- submitting：禁用生成按钮，显示“正在生成”。
- success：保存 AppSpec 并进入预览。
- error：显示易懂错误，保留输入。
- 保存提示：本地写入成功后显示已保存；失败时提示当前数据可能未持久化。

### 完成条件

- 生成成功后进入预览。
- 非 2xx 响应能被前端按错误类别处理。
- 重试不会重复清空用户输入。
- P0 CRUD、搜索、筛选只操作浏览器数据。

## 10. RunBook 6：本地运行与构建预览

在项目根目录分别执行：

    npm run dev
    npm run build
    npm run preview

npm run dev 是默认本地模式，不要求 workers.dev。只有要通过远程 binding 使用 Workers AI 时才运行 npm run dev:remote；该模式需要 Cloudflare 登录和 workers.dev 子域名。不要将 l 作为 npm run dev 的命令参数；交互式模式若提示选择 local/remote，应在终端提示中按键选择。

本地人工验收：

1. 首页可打开，输入框和示例可用。
2. 生成请求能到达 Worker。
3. 生成结果通过 schema 后才渲染。
4. 新增、编辑、完成、删除、搜索、筛选均能操作。
5. 刷新后 AppSpec 和记录恢复。
6. 暂时移除本地 Secret 时页面显示可理解错误，而不是空白页。
7. Turnstile 无有效 token 时 Worker 拒绝生成。

如项目模板生成的脚本名称与上述命令不同，以 package.json 中脚本为准，并在 README 中记录最终命令。

## 11. RunBook 7：发布到 Cloudflare workers.dev

### 11.1 登录和首次部署

    npx wrangler login
    npm run build
    npm run preview
    npx wrangler deploy

首次在 Cloudflare 启用 workers.dev 子域名后，记录完整 Demo URL。确认 /api/health 和首页路径同域可访问。

### 11.2 设置生产变量与 Secret

在 Cloudflare Dashboard 或 Wrangler 中设置：

- AI_PROVIDER。
- AI_MODEL。
- AI_BASE_URL（仅外部兼容 API）。
- AI_ENABLED=true。
- TURNSTILE_SECRET_KEY Secret。
- AI_API_KEY Secret（仅外部模型模式）。
- VITE_TURNSTILE_SITE_KEY 构建时公开变量。

每次变更 Worker Variables 或 Secrets 后，重新部署并执行发布验收路径。

### 11.3 GitHub 交付

提交源码前确认：

- .dev.vars、.env、本地模型密钥没有进入 Git。
- README 有安装、开发、构建和部署方式。
- README 说明 localStorage 数据只在当前浏览器/设备。
- README 说明模型 Adapter、安全边界和已知限制。
- 仓库地址为 https://github.com/chtic123/atoms-mini，默认分支为 main。
- GitHub 仓库权限符合笔试提交要求，评审者能够访问源码。

### 11.4 提交并推送源码

在仓库根目录检查远端和待提交文件：

    git remote -v
    git status --short
    git diff --check

确认未包含本地配置、密钥、构建产物或 node_modules 后，提交并推送到 main：

    git add .
    git diff --cached --check
    git commit -m "feat: build Atoms Mini MVP"
    git push -u origin main

若 GitHub 仓库已出现其他提交，先同步并检查差异，不要强制推送：

    git fetch origin
    git log --oneline --graph --decorate --all -10
    git pull --rebase origin main
    git push origin main

若 main 有分支保护规则，则改为创建功能分支并通过 Pull Request 合并：

    git switch -c feat/atoms-mini-mvp
    git push -u origin feat/atoms-mini-mvp

推送后在 GitHub 检查最新提交和 docs/ 下三份文档可打开；再确认仓库首页的 README 与 Cloudflare Demo 地址可供评审使用。

## 12. 发布门槛（Go / No-Go）

所有 P0 项通过才发布 Demo：

- 首页和工作台无登录可访问。
- 生成 API 返回合法 AppSpec。
- 模型失败、超时、限流和错误 JSON 均有用户反馈。
- CRUD、搜索、筛选可用。
- 刷新恢复成功。
- Turnstile 在 Worker 端校验。
- Provider/API Key 没有暴露在前端、GitHub 或日志。
- workers.dev 地址和 GitHub 仓库可供评审访问。
- README 和演示脚本已完成。

任一 P0 条件未满足时，先修复后再提供 Demo 链接；P1 不作为发布门槛。

## 13. 回滚和故障处置

### 13.1 页面或 API 发布后异常

1. 将源码恢复到最后一个已知可用提交，或使用 Git revert 生成回滚提交。
2. 重新执行构建预览。
3. 使用 Wrangler 重新部署。
4. 再次检查首页、/api/health 和生成入口。
5. 在 README 或交付说明中记录回滚版本和已知问题。

操作命令：

    git log --oneline -5
    git revert <造成故障的提交哈希>
    npm run build
    npm run preview
    npx wrangler deploy

### 13.2 模型费用或异常流量

1. 在 Cloudflare Worker Variables 将 AI_ENABLED 设为 false 并部署，或在 Worker handler 中提供已部署的熔断开关。
2. 检查模型供应商用量、账单和 Worker 429/5xx 日志。
3. 若使用外部模型，按供应商控制台流程撤销或轮换 API Key。
4. 使用 Wrangler 更新 Cloudflare Worker Secret。
5. 恢复服务前确认 Turnstile、限流和供应商预算上限仍然启用。

### 13.3 用户本地数据异常

1. 不要在升级时自动删除 localStorage。
2. 保留原始版本化 Workspace key。
3. 若新 schema 无法读取旧值，展示恢复提示并提供创建空 Workspace 的路径。
4. 通过 schema 版本迁移函数修复格式；不要让 Worker 保存用户记录。

### 13.4 密钥泄露

1. 立即在模型供应商或 Turnstile 控制台撤销泄露的密钥。
2. 使用 Wrangler 写入新 Secret。
3. 重新部署并确认请求成功。
4. 从 Git 历史或日志中移除泄露内容，并检查是否仍有可访问副本。
5. 记录发生时间、受影响密钥类型和轮换完成状态。

## 14. 运行注意事项

- Workers Free 动态 Worker 请求每天有额度；静态资源请求免费且不限量。
- Workers AI 免费额度是每日 10,000 Neurons；超过后是否停止或收费取决于 Workers 计划及具体模型条件，部署前按所选模型核验。
- Turnstile 负责提高自动化滥用成本，不是用户身份验证。
- Workers Rate Limiting 是按 location 近似计算，不能替代模型供应商预算控制。
- 若之后需要云端保存用户应用、跨设备或协作，先补充身份认证、租户隔离和数据保留设计，再引入 D1。
- D1 当前 Free 超出每日行读写限额后查询会失败至额度重置；因此不用于 MVP 的用户数据存储。

## 15. 交付后清单

- [ ] PRD、技术方案和本 RunBook 均已纳入项目文档。
- [ ] 源码已推送至 https://github.com/chtic123/atoms-mini 的 main 分支，或经 Pull Request 合并。
- [ ] Demo 使用 workers.dev 地址。
- [ ] GitHub 源码可访问，仓库没有密钥。
- [ ] README 可从零启动项目。
- [ ] 已完成 P0 发布门槛。
- [ ] 演示脚本按“生成 → 新增 → 完成 → 筛选 → 刷新恢复”执行。
- [ ] 项目维护者知道如何关闭 AI_ENABLED、轮换 Secret 和回滚代码。

## 16. 官方参考

- [Cloudflare React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)
- [Workers SPA 路由](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)
- [Workers 静态资源计费和限制](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
- [Workers 定价](https://developers.cloudflare.com/workers/platform/pricing/)
- [Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Turnstile 计划](https://developers.cloudflare.com/turnstile/plans/)
- [Turnstile 服务端校验](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- [Workers AI 定价](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [D1 FAQ](https://developers.cloudflare.com/d1/reference/faq/)
