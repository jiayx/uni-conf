# @uni-conf/web

UniConf 的 React 单页应用。页面只负责管理数据、展示兼容性和调用导出接口；节点、规则和完整配置的最终序列化由 Worker 统一完成。

## 页面

- `/`：概览、快捷刷新订阅与添加规则、通用完整配置链接和二维码
- `/sources`：订阅链接管理与配置节点导入
- `/nodes`：节点搜索、筛选、批量启停和手动录入
- `/collections`：节点组、过滤、去重、排序与自动地区/标签分组
- `/groups`：分流策略（基础分流模式、业务场景开关、默认出口偏好与自定义策略组）
- `/rules`：分流规则（手动规则与远程规则集双标签页，支持从分流策略深链定位规则集）
- `/export`：完整配置和节点订阅、客户端预览与下载、高级导出档案
- `/settings`：界面、DNS、自动刷新和数据备份设置

## 开发

从仓库根目录运行：

```bash
pnpm dev
pnpm --filter @uni-conf/web test
pnpm --filter @uni-conf/web typecheck
pnpm --filter @uni-conf/web lint
pnpm --filter @uni-conf/web build
```

开发服务器通过 `cf dev`（`@cloudflare/vite-plugin`）启动，默认监听 `http://localhost:8787`，同进程提供前端页面和 `/api`、`/sub` Worker 接口。

## 约束

- 用户可见文案放在 `src/i18n/zh.json` 和 `src/i18n/en.json`
- 页面通过 `src/lib/api.ts` 访问 Worker
- 导出格式、规则兼容性和客户端能力来自 `@uni-conf/shared`
- 带有实际改动的表单接入统一的未保存更改保护
- 样式使用全局设计变量和 CSS Modules，避免在页面内复制基础弹窗或表单行为
