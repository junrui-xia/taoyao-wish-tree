# 桃夭愿境 · Taoyao Wish Tree

在会呼吸的桃花树下，写下愿望，看它化作一朵永不凋零的桃花。

Taoyao Wish Tree is an interactive peach-blossom wish tree web app. Visitors
write a wish, watch it bloom on a living canvas tree, and can revisit wishes
shared across accounts and devices.

![桃夭愿境](public/visuals/taoyao-main-cinematic.webp)

## 功能 · Features

- **互动桃花树**：Canvas 渲染的桃花树，愿望以桃花、桃花结、灯笼等形态挂上枝头，带开花仪式动画。
- **跨账号/跨设备共享**：愿望保存在服务端，登录后在不同设备上看到同一棵树。
- **回响与点赞**：可以打开他人的桃花，留下评论（回响）并点赞。
- **自托管账号网关**：`server/gateway.mjs` 提供注册/登录、会话、限流与管理员清理工具，账号与愿望数据存放在本地文件/SQLite 中，不依赖第三方账号服务。
- **管理员工具**：管理员账号可按类型清理指定账号的愿望。
- **完整测试**：愿望管理、仪式动画、管理员清理与网关集成测试（`tests/`、`server/gateway.integration.test.mjs`）。

## 技术栈 · Tech stack

- Next.js / React 19 / TypeScript（通过 [vinext](https://github.com/cloudflare/vinext) 运行）
- Tailwind CSS 4
- Drizzle ORM + Cloudflare D1 schema（`db/`、`drizzle/`）
- 原生 Node.js 网关（`server/gateway.mjs`，SQLite 存储）
- ESLint、Node.js 内置测试运行器

## 快速开始 · Quick start

需要 Node.js `>=22.13.0`。

```bash
npm install
npm run dev
```

构建与测试：

```bash
npm run build
npm test
npm run lint
```

## 自托管网关 · Self-hosted gateway

账号网关是独立的 Node.js 服务，负责登录会话并把请求转发到上游应用。
复制 `.env.example` 为 `.env` 并填写自己的值（真实密钥不要提交到 Git）：

```bash
SESSION_SECRET=<至少 32 字节的随机值>
ADMIN_BOOTSTRAP_PASSWORD=<首次启动时创建 admin 管理员账号的强密码>
PORT=8080
HOST=0.0.0.0
UPSTREAM=http://127.0.0.1:8081
PUBLIC_ORIGIN=https://example.com
```

首次启动时网关会用 `ADMIN_BOOTSTRAP_PASSWORD` 创建名为 `admin` 的管理员
账号；确认创建成功后应从环境中移除该变量。更多说明见
[docs/deployment.md](docs/deployment.md)。

## 项目结构 · Project layout

```text
app/        页面、组件与前端逻辑（桃花树 Canvas、仪式动画、管理员对话框）
db/         Drizzle schema
drizzle/    数据库迁移元数据
server/     自托管账号网关与集成测试
tests/      单元与渲染测试
worker/     Cloudflare Worker 入口
public/     站点视觉素材
docs/       部署说明
```

## 状态 · Status

个人项目，持续维护中。欢迎通过 Issue 反馈问题或提出想法。

## 许可 · License

代码以 [MIT License](LICENSE) 开源。`public/visuals/` 下的图片素材
不随代码一同授权，保留所有权利。
