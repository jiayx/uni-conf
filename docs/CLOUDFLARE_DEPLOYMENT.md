# 部署到 Cloudflare

UniConf 部署后会使用以下 Cloudflare 服务：

- Workers：运行服务并提供管理页面、API 和订阅地址
- D1：保存订阅、节点、规则和导出配置
- KV：保存缓存和限流数据

可以选择一键部署或命令行部署，两种方式选择一种即可。

## 方式一：一键部署

适合希望通过 Cloudflare 页面完成部署的用户。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jiayx/uni-conf)

### 1. 登录并创建项目

点击上面的按钮，登录 Cloudflare，然后按照页面提示连接 GitHub 或 GitLab。

Cloudflare 会复制 UniConf 仓库，并为项目创建 D1、KV 和 Worker。

### 2. 填写访问密钥

部署页面需要填写：

| 配置      | 说明                                                     |
| --------- | -------------------------------------------------------- |
| `API_KEY` | 管理页面的访问密钥。请使用足够长的随机字符串，并妥善保存 |

`API_KEY` 不是配置导出的订阅 Token。订阅 Token 会在创建导出档案时由 UniConf 自动生成。

Workers.dev 地址由项目名称和账号的 Workers.dev 子域组成，Cloudflare 部署页面会显示这两项。

### 3. 开始部署

确认配置后开始部署。Cloudflare 会自动：

1. 安装依赖并构建应用。
2. 初始化 D1 数据库。
3. 部署 Worker 和管理页面。
4. 绑定 KV 和定时任务。

等待部署状态变为成功，然后打开 Cloudflare 显示的访问地址。

### 4. 首次使用

1. 打开部署地址。
2. 输入部署时设置的 `API_KEY`。
3. 进入管理页面并添加订阅。
4. 在配置导出页面生成订阅地址。

### 5. 后续更新

一键部署会在你的 GitHub 或 GitLab 账号中创建仓库，并连接 Workers Builds。后续向该仓库的生产分支推送代码时，Cloudflare 会重新构建并部署。

## 方式二：命令行部署

适合希望自己管理 Cloudflare 资源和发布过程的用户。

### 1. 准备环境

需要：

- Cloudflare 账号
- Node.js 22.13+（22.x）、24.x 或 26+
- pnpm 12.3.4（与仓库 packageManager 一致）
- UniConf 源代码

安装依赖：

```bash
pnpm install --frozen-lockfile
```

登录 Cloudflare：

```bash
pnpm exec cf auth login
pnpm exec cf auth whoami
```

### 2. 构建并部署

执行：

```bash
pnpm build
pnpm run deploy
```

`pnpm run deploy` 会先应用 D1 migration（按名称查找或创建 `uni-conf-db` 并执行迁移），再通过 `cf deploy --mode production` 部署 Worker 和管理页面。Cloudflare 会根据 `apps/web/cloudflare.config.ts` 自动创建或复用 D1 和 KV；如需显式指定已有资源 ID，可通过 `CLOUDFLARE_D1_DATABASE_ID` 和 `CLOUDFLARE_KV_NAMESPACE_ID` 环境变量传入，不要把账号专属 ID 提交到公共仓库。

### 3. 设置访问密钥

首次部署完成后执行：

```bash
read -s UNICONF_API_KEY
pnpm exec cf workers secrets update API_KEY --worker uni-conf --type secret_text --text "$UNICONF_API_KEY"
unset UNICONF_API_KEY
```

不要把访问密钥写入 `apps/web/cloudflare.config.ts` 或提交到 Git。

### 4. 验证部署

打开以下地址检查服务状态：

```text
https://你的部署地址/api/health
https://你的部署地址/api/ready
```

`/api/ready` 返回成功后，打开管理页面并输入 `API_KEY`。

如果需要执行完整检查：

```bash
export UNICONF_BASE_URL=https://你的部署地址
read -s UNICONF_API_KEY
export UNICONF_API_KEY
pnpm smoke
unset UNICONF_API_KEY
```

### 5. 配置自定义域名

在 Cloudflare 控制台进入对应 Worker，打开域名与路由设置并添加自定义域名。

管理页面和 API 默认使用当前请求的同源地址，因此更换自定义域名后无需修改 Worker 配置。

更新和故障处理见[日常维护与故障处理](./OPERATIONS.md)。

## 相关文档

- [部署后的运维](./OPERATIONS.md)
- [Cloudflare Deploy Buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
- [Cloudflare CLI (`cf`) 配置](https://developers.cloudflare.com/cf/projects/cloudflare-config/)
- [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
- [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
