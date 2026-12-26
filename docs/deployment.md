# 部署说明 · Deployment

桃夭愿境由两部分组成：

1. **应用**（Next.js / vinext）：`npm run build` 后用 `npm run start` 运行，
   或部署到支持 vinext 的平台。
2. **账号网关**（`server/gateway.mjs`）：原生 Node.js 服务，负责注册、
   登录会话、愿望数据的本地存储（JSON + SQLite），并把请求转发到上游应用。

## 网关环境变量

参考根目录 `.env.example`。要点：

- `SESSION_SECRET` 必填，至少 32 字节随机值；更换它会使已有会话失效。
- `ADMIN_BOOTSTRAP_PASSWORD` 仅首次启动需要，用于创建名为 `admin` 的
  管理员账号；创建成功后应从环境中移除。
- `UPSTREAM` 指向应用进程的地址；`PUBLIC_ORIGIN` 填对外访问的完整源
  （协议 + 域名），用于 Cookie 与跨站校验。
- `USERS_FILE` / `WISHES_DB` 可指定账号与愿望数据的存放路径，
  默认在网关目录下的 `data/` 中；请把该目录纳入备份，并确保只有
  运行账号可读写。

## 安全建议

- 真实密钥只放在服务器环境变量或权限受限的环境文件中，不要提交到 Git。
- 对外只暴露反向代理的 HTTPS 入口，网关与应用端口只监听本机或内网。
- 定期备份账号文件与愿望数据库，升级前先做一份快照。
