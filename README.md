# 3D 模型配色预览

一个站点展示一个当前发布的模型。访客无需登录，管理者用一个独立密码登录。首次运行展示内置 90B 示例。前端和 Node.js 服务同源运行，无需 Gemini API 密钥或前端构建步骤。

| 入口 | 能做什么 |
| --- | --- |
| `/` | 旋转、缩放、切换视角、点击或从列表选择部件、换色、恢复默认、保存预览图 |
| `/admin` | 登录，上传 GLB，命名模型和部件，选择可换色区域，预览，发布，恢复 90B 示例 |

## Google AI Studio 和 Cloud Run

1. 将解压后项目根目录中的文件放入自己的 GitHub 仓库，确保根目录有 `package.json`、`server.js`、`index.html` 和 `assets/`，保留二进制模型和图片。不要上传 `.env`、`data/`、`node_modules/` 或服务账号密钥。
2. 在 [Google AI Studio Build](https://ai.google.dev/gemini-api/docs/aistudio-build-mode) 的加号菜单选择 **Import from GitHub**，导入该仓库。ZIP 是源码备份，导入方式以界面为准。可给 Build 以下指令。

   > 保留现有 Node.js 22 全栈应用、静态资源和 GLB。运行 npm ci，用 npm run dev 启动，生产使用 npm start，端口由 PORT 提供。保留 /、/admin 和 /api 路由，无需改成 React 或添加 AI 功能。ADMIN_PASSWORD 和 MODEL_BUCKET 仅读取服务端环境变量。

3. 在 Google Cloud 创建一个**私有** Cloud Storage 存储桶。为 Cloud Run 运行此服务的服务账号在该桶上授予 [Storage Object User](https://docs.cloud.google.com/storage/docs/access-control/iam-roles) 角色。服务通过默认应用身份访问存储桶，无需把服务账号密钥放进源码。
4. 在服务端把 `ADMIN_PASSWORD` 设为至少 12 位的随机密码，建议使用 Secret Manager。将 `MODEL_BUCKET` 设为桶名，例如 `my-private-models`，不加 `gs://`。部署到 Cloud Run 后检查该版本的环境变量和运行身份。仅设置预览环境不会保证线上环境同步。预览和正式环境建议用不同的桶。
5. 访问部署网址加 `/admin`，登录并发布。用无痕窗口打开根网址验证。发给用户的是部署后的 HTTPS 根网址。不要分享编辑工作区或管理密码。

[Cloud Run 本地文件系统](https://docs.cloud.google.com/run/docs/container-contract#filesystem)随实例停止而清空。因此在 Cloud Run 检测到未配置桶时，服务会关闭发布和登录，保留示例预览。若 AI Studio 预览环境没有桶的访问权限，可在预览时留空 MODEL_BUCKET 测试临时数据，正式部署后在 Cloud Run 配置桶并重新发布。GitHub Pages 仅能展示内置 90B 静态示例，无法运行后台。

## 本机运行

使用 Node.js 22 或更新版本。在项目根目录运行以下命令。

```sh
npm ci
cp .env.example .env
# 在 .env 中填写 ADMIN_PASSWORD，保留 MODEL_BUCKET 为空
npm start
```

打开 [用户页](http://localhost:3000/) 和 [管理页](http://localhost:3000/admin)。本机发布内容默认保存在 `data/`。重启服务保留数据。可用 `npm test` 在临时目录运行接口测试。

## 管理与发布

- 选择内嵌贴图和几何数据的 GLB 2.0 文件，最大 28 MiB，最多 1000 个部件。建议使用 PNG 或 JPEG 贴图。3D 交互需要浏览器支持 WebGL 2。
- 默认按材质识别。点模型定位对应行，点行内色点高亮部件。共用材质的多个网格可选择按网格拆分，切换时会重置部件设置。单一网格内使用同一材质的连续表面需先在建模软件里分区。
- 勾选允许用户换色的部件，至少保留一项。名称最多 80 个字符，可换色名称不能重复。未勾选部件保留原外观。90B 示例的整机预设和屏幕控制仅对内置模型生效。
- 点击“预览用户页”试色。预览颜色和访客操作都不会写入模型。文件选择和编辑仅保留在当前页面，点击“发布到用户页”时才上传并生效。刷新用户页即可看到最新版本。发布新模型会替换当前展示内容，历史 GLB 文件仍保留在存储中。
- 登录凭据只放在当前页面内存，刷新后需重新登录。登录令牌有效期 8 小时，更换服务端密码可使旧令牌失效。
- 用户页没有上传、修改配置或下载原始模型的按钮。交互式 3D 渲染要求浏览器接收模型数据，公开展示的 GLB 无法保证防提取，请只发布可公开展示的模型。
