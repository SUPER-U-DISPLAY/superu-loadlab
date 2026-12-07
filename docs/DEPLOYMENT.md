# GitHub Pages 发布

此项目是独立的静态浏览器应用。Node.js 只用于构建和测试；访问者无需安装 Node.js。推荐构建环境为 Node.js 22。

## 自动发布

1. 在 GitHub 仓库的 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
2. 推送到 `main`，或者在 **Actions → Test and deploy LoadLab → Run workflow** 手动运行。
3. 工作流依次安装锁定版本的依赖、运行回归测试、构建 `dist`，通过后发布。
4. 以部署任务返回的 `page_url` 为正式访问地址。失败时保留上次成功发布的版本。

Pull Request 只运行测试和构建，不发布。工作流使用 GitHub 自动提供的短期凭据，不需要另存个人访问令牌。

GitHub Pages 能否从私有仓库发布取决于账号套餐；普通 Pages 网站即使源仓库是私有的，网页本身也可能公开。此应用不将导入清单上传到服务器，客户文件也不应提交到仓库或放入 `public/`。

## 本地开发及独立托管

```bash
npm ci
npm test
npm run build
npm run preview
```

可将整个 `dist/` 发布到任意支持 JavaScript 和 WebAssembly 的静态托管。`base: './'` 使用相对资源地址，兼容 GitHub 项目子路径。必须完整部署所有资源，首次运输模拟会按需加载 Rapier 引擎。

## 从原站迁移项目

浏览器的本机存储按网站来源隔离。原站保存的项目不会自动出现在新网址：先在原站导出项目 JSON，再在新站选择“导入项目”。导入会复核清单及布局，运输测试的旧通过状态不会直接生效。

首次网络下载量与排柜计算时间是两个不同问题。引擎延迟加载减少首次页面所需下载量，但完整订单的排柜和模拟仍使用访问者电脑的计算能力；这次迁移不改变搜索预算、装柜规则或运输测试门槛。
