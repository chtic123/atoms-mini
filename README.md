# Atoms Mini

Atoms Mini 是一个受约束的自然语言应用生成器。描述一个轻量列表或数据管理工具，AI 返回经过 Zod 校验的 AppSpec，React 将其渲染成可交互应用。

## 核心流程

输入需求 → 生成应用结构 → 新增/编辑/完成/删除记录 → 搜索与筛选 → 刷新后恢复。

生成 API 使用 Hono Worker。模型由 Workers AI 或 OpenAI 兼容 Provider Adapter 提供；模型密钥保存在 Worker Secret 中。模型只能提供 JSON 结构，服务端和浏览器都会校验 schema，不执行模型生成的代码。用户应用与记录存储在当前浏览器的 localStorage，不提供跨设备同步。

## 本地启动

1. 使用 Node.js 20.19+ 或 22.12+。
2. 安装依赖：npm install
3. 复制本地 Turnstile 测试配置：cp .dev.vars.example .dev.vars
4. 启动本地模式：npm run dev

本地模式不要求开通 workers.dev，可以正常打开页面、访问 /api/health 并操作 localStorage。默认模式会跳过 Workers AI 远程绑定，因此生成请求会返回明确提示。需要调用真实 Workers AI 时，先登录并开通 workers.dev，然后运行 npm run dev:remote。也可以将 AI_PROVIDER 切换到 openai-compatible，在 wrangler.jsonc 中配置模型地址和模型 ID，并在 .dev.vars 中填写开发用 AI_API_KEY。

本地 Turnstile 测试密钥只用于开发。真实模型密钥放在 .dev.vars，不要提交到 Git。

## 模型配置

默认使用 Workers AI，参数在 wrangler.jsonc 的 vars 中配置：

- AI_PROVIDER：workers-ai 或 openai-compatible
- AI_MODEL：模型标识
- AI_BASE_URL：OpenAI 兼容服务的固定 API 基础地址
- AI_TIMEOUT_MS、AI_MAX_OUTPUT_TOKENS：请求超时和输出长度
- AI_ENABLED：生成服务熔断开关

使用 OpenAI 兼容服务时，把 AI_PROVIDER 设为 openai-compatible，在 .dev.vars 中设置 AI_API_KEY，并在 wrangler.jsonc 或 Cloudflare Variables 中设置可信 AI_BASE_URL 和 AI_MODEL。生产密钥必须通过 npx wrangler secret put AI_API_KEY 写入 Worker Secret。

Turnstile 的公开 Site Key 使用 VITE_TURNSTILE_SITE_KEY；服务端 Secret 使用 TURNSTILE_SECRET_KEY。生产部署必须通过 Wrangler Secret 保存 TURNSTILE_SECRET_KEY，并在 Turnstile 控制台允许生产域名。

## Cloudflare 部署

首次部署顺序：

    npx wrangler login
    npm run deploy

首次部署后设置 Turnstile 服务端 Secret：

    npx wrangler secret put TURNSTILE_SECRET_KEY

若使用外部模型，再设置：

    npx wrangler secret put AI_API_KEY

生产构建前，将生产 Turnstile site key 注入 VITE_TURNSTILE_SITE_KEY，然后再次运行 npm run deploy。首次部署后将 workers.dev 地址加入 Turnstile widget hostname。生产密钥只通过 Wrangler Secret 设置，不写进源码、普通 vars 或前端 bundle。

## 目录

- src/：React 生成器和工作台 UI
- shared/：AppSpec 与 Workspace schema
- worker/：Hono API、Turnstile 校验、速率限制和模型 Provider
- docs/：PRD、技术方案与 RFC RunBook

## 范围与已知限制

- 只支持轻量列表和数据管理应用，不生成任意代码。
- 记录存储在当前设备的浏览器 localStorage；清理浏览器数据会移除应用和记录。
- 没有账号、云端数据同步、团队协作或历史版本。
- 生成需要有效的 Turnstile 与模型配置；没有配置时接口返回明确错误，不返回假成功数据。
