# 3D 模型配色预览

一个站点展示一个当前发布的模型。访客无需登录，管理者用一个独立密码登录。首次运行展示内置 90B 示例。前端和 Node.js 服务同源运行，无需 Gemini API 密钥或前端构建步骤。

| 入口 | 能做什么 |
| --- | --- |
| `/` | 旋转、缩放、切换视角、点击或从列表选择部件、换色、恢复默认、保存预览图 |
| `/admin` | 登录，上传 GLB，命名模型和部件，选择可换色区域，预览，发布，恢复 90B 示例 |

## Antigravity Apps 免费部署（Cloud Run + Cloud Firestore）

无需绑定结算卡或手动建存储桶。在 Cloud Run 上未设置 `MODEL_BUCKET` 时，服务会自动启用 **Cloud Firestore** 持久化存储（将大于 512 KiB 的 GLB 自动分片保存、在实例内缓存当前模型，并在发布新模型后自动清理旧模型分片以节省免费配额）。

1. 在 **Antigravity App**（切换到 **Remote**）、[antigravity.google.com](https://antigravity.google.com) 或 `agy --remote-agent` 中开启 **Remote Agents** 会话，并关联本 GitHub 仓库（`main` 分支）。
2. 连接 **Google Cloud: Antigravity Apps**（使用符合条件的个人 Google AI Pro / Ultra 账号即可获免费 Starter Tier 项目）。
3. 让 Remote Agent 执行 `npm ci`、开通默认 **Cloud Firestore** 数据库（应用根目录的 `firestore.rules` 禁止客户端直连），并在部署到 Cloud Run 时配置环境变量 `ADMIN_PASSWORD`（至少 12 位随机密码）。
4. 部署完成后访问 `<部署网址>/admin` 登录管理后台，用无痕窗口打开根网址验证访客换色页。

> 注意：Starter Tier 采用直接上传（`--no-build`），`.gcloudignore` 已保留 `node_modules/`；部署前请先执行 `npm ci` 安装依赖。

## Google AI Studio / 标准 Cloud Run + Cloud Storage（可选）

如果部署在已绑定结算账号的标准 Google Cloud 项目并希望改用对象存储：

1. 在 Google Cloud 创建一个**私有** Cloud Storage 存储桶，为 Cloud Run 运行服务账号在该桶上授予 [Storage Object User](https://docs.cloud.google.com/storage/docs/access-control/iam-roles) 角色。
2. 在 Cloud Run 环境变量中配置至少 12 位的 `ADMIN_PASSWORD` 以及 `MODEL_BUCKET`（仅填桶名，不含 `gs://`）。配置 `MODEL_BUCKET` 后会自动优先使用 Cloud Storage。

GitHub Pages 仅能展示内置 90B 静态示例，无法运行后台。

## 本机运行

使用 Node.js 22 或更新版本。在项目根目录运行以下命令。

```sh
npm ci
cp .env.example .env
# 在 .env 中填写 ADMIN_PASSWORD，保留 MODEL_BUCKET 为空
npm start
```

打开 [用户页](http://localhost:3000/) 和 [管理页](http://localhost:3000/admin)。本机发布内容默认保存在 `data/`，重启服务保留数据。可用 `npm test` 运行接口与存储自动化测试。

## 管理与发布

- 选择内嵌贴图和几何数据的 GLB 2.0 文件，最大 28 MiB，最多 1000 个部件。建议使用 PNG 或 JPEG 贴图。3D 交互需要浏览器支持 WebGL 2。
- 默认按材质识别。点模型定位对应行，点行内色点高亮部件。共用材质的多个网格可选择按网格拆分，切换时会重置部件设置。单一网格内使用同一材质的连续表面需先在建模软件里分区。
- 勾选允许用户换色的部件，至少保留一项。名称最多 80 个字符，可换色名称不能重复。未勾选部件保留原外观。90B 示例的整机预设和屏幕控制仅对内置模型生效。
- 点击“预览用户页”试色。预览颜色和访客操作都不会写入模型。文件选择和编辑仅保留在当前页面，点击“发布到用户页”时才上传并生效。刷新用户页即可看到最新版本。发布新模型会替换当前展示内容；使用 Firestore 模式时会自动清理被替换的旧模型分片。
- 登录凭据只放在当前页面内存，刷新后需重新登录。登录令牌有效期 8 小时，更换服务端密码可使旧令牌失效。
- 用户页没有上传、修改配置或下载原始模型的按钮。交互式 3D 渲染要求浏览器接收模型数据，公开展示的 GLB 无法保证防提取，请只发布可公开展示的模型。
