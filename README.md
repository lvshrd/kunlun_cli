
<h1 align="center">
  <img src="https://raw.githubusercontent.com/lvshrd/kunlun_cli/main/asset/kunlun-logo-transparent.svg" alt="kunlun-cli 图形标志" width="112">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/lvshrd/kunlun_cli/main/asset/kunlun-wordmark-dark.svg">
    <img src="https://raw.githubusercontent.com/lvshrd/kunlun_cli/main/asset/kunlun-wordmark.svg" alt="kunlun-cli" width="420">
  </picture>
</h1>

<p align="center">让本机 AI Agent 在你的身份和权限下，处理昆仑智联云文档与表格。</p>
<p align="center">
  <a href="https://www.npmjs.com/package/@lvshrd/kunlun-cli"><img src="https://img.shields.io/npm/dm/%40lvshrd%2Fkunlun-cli?logo=npm&amp;label=downloads%2Fmonth" alt="npm 月下载量"></a>
</p>

用自然语言描述任务，Agent 通过 Skill 选择命令，kunlun-cli 负责授权、调用开放平台并返回可核对的结果。适用于能调用本机终端的 Agent；云端操作需要能访问昆仑平台的办公网络。

## 当前能力

下表对应当前源码。本机安装版本可用 `kunlun-cli --version` 查看。

| 能力 | 可以做什么 |
| --- | --- |
| 六类资源发现 | 按关键词搜索本人可见的文档（含 DocX）、Sheet、Base、文件、幻灯片和思维笔记，支持类型筛选与当前页精确标题匹配；按名读取仅搜索 doc 类候选并读取唯一 DocX。Base、Sheet、文件搜索已实测；幻灯片、思维笔记尚未逐类实测。 |
| 阅读文档 | 通过 DocX 链接或 ID 读取正文、层级和版本，报告完整性及未展开内容，发现内嵌表格、画板等资源。 |
| 撰写与修改 | 将 Markdown 转换为昆仑原生块创建文档、追加正文：一至九级标题、引用、有序/无序及嵌套列表、待办、代码块、分割线以及行内加粗/斜体/删除线/行内代码/链接；读取时按 Markdown 回显。可替换单个文本片段中的唯一匹配内容，支持预览、版本检查与读回核对。可按 `block_id` 列出正文块并删除明确的段落、标题或嵌入引用（`docs blocks list/delete`），支持只读预览、版本检查与删后核对。创建可用 `--path "项目/子目录"` 按名称定位，目录不存在时逐级新建；不指定则落在个人云空间根目录。`--folder-token` 保留为高级入口。 |
| 评论 | 添加和修改全文评论，列出/读取评论与回复，解决或重开评论，修改和删除已有回复；`docs comments update` 改正文无需 reply_id。平台未提供新增回复接口，因此暂不支持回复评论。 |
| 普通文档表格 | 在文档内创建带内容的表格，按矩阵读取和修改简单单元格文字。 |
| 电子表格 Sheets | 在文档内新建并嵌入电子表格，用 JSON 一次填入内容；查询工作表、读取指定区域、覆盖写入、插入追加和清空内容。 |
| 多维表格 Base | 在文档内新建并嵌入 Base，用 JSON 初始化文字/数字字段和记录，复用默认空白记录；查询数据表，增删改查记录，新增、修改及删除非主字段。 |
| OKR | 查询周期和本人 OKR，新增、读取和更新已发布目标或关键结果的文字进展。受限于昆仑智联接口，暂不支持直接创建新的OKR。[OKR Skill](skills/kunlun-okr/SKILL.md) |
| 本机 Agent 集成 | 分发文档、表格、OKR 和共享鉴权 Skill，支持本人浏览器授权、登录刷新、脱敏诊断和结构化 JSON 结果。 |

当前文档正文写入支持 Markdown 转原生块（标题、引用、有序/无序及嵌套列表、待办、代码块、分割线与常见行内样式），但 Markdown 表格不会自动转换，图片、截图、多栏、复杂富文本样式、文档移动/重命名/整篇删除尚未实现。删除嵌入引用块需显式 `--allow-embedded`，并须另行核对底层 Sheets/Base 资源是否留存；该副作用尚未在目标环境实测确认。评论仅支持全文评论，不支持局部评论、新建回复和图片评论下载。普通表格限未合并、每格一个普通段落；创建最多 9×9，读取最多 81 格，修改最多 50 格。Sheets 暂不支持原生布尔值；Base 的 JSON 初始化只用于本次新建的数据表。跨表自动同步、表格行列结构调整和画板内容操作尚未实现。

## 工作原理

<p align="center">
  <img src="https://raw.githubusercontent.com/lvshrd/kunlun_cli/main/asset/kunlun-workflow.svg" alt="kunlun-cli 工作流程：用户向 Agent 描述任务，Agent 通过 Skill 和 CLI 调用昆仑开放平台，再核对并返回结果" width="1000">
</p>

图示展示调用与授权流程：Skill 提供操作指引，CLI 在本机执行命令，昆仑开放平台负责实际资源访问，执行结果返回本机 Agent。应用权限、本人授权和文档分享权限共同决定可操作范围。代码分层见[架构说明](https://github.com/lvshrd/kunlun_cli/blob/main/docs/ARCHITECTURE.md)。

## 安装与更新

需要 **Node.js 22.18+、npm**，支持 Windows、macOS 和 Linux。安装和更新使用同一条命令：

```sh
npm install --global @lvshrd/kunlun-cli@latest
kunlun-cli --version
```

PowerShell 若遇到脚本执行策略限制，使用 `kunlun-cli.cmd`。安装后找不到命令时，确认 npm 全局目录已加入 PATH，并重启终端与 Agent。离线安装和旧版迁移见[开发指南](https://github.com/lvshrd/kunlun_cli/blob/main/docs/DEVELOPMENT.md)。

## 首次使用

先向维护者领取批准使用的 App ID 和 Secret；也可以按[开发指南](https://github.com/lvshrd/kunlun_cli/blob/main/docs/DEVELOPMENT.md)配置自己的应用。然后在终端执行：

```sh
kunlun-cli config init
kunlun-cli skills install --dir .codex/skills
kunlun-cli auth login
```

`config init` 在本机终端隐藏输入 Secret。`auth login` 打开浏览器，由本人确认账号和授权。`.codex/skills` 是目录示例，需改为当前 Agent 实际发现技能的目录。配套 Skill 会同级安装，安装后开启新的 Agent 对话。

更新程序会保留应用配置和登录态。备份自行修改的 Skill 后，用 `skills install --dir <实际目录> --force` 同步技能；版本新增权限时，需重新 `auth login`。

### 默认授权

`kunlun-cli auth login` 默认请求以下六项用户权限。可用 `kunlun-cli auth scopes` 查看当前版本的默认权限。`drive:drive` 同时覆盖云文档列表、评论和目录创建，原先单独的 `drive:drive.metadata:readonly` / `drive:drive:readonly` 已移除；旧登录态需重新 `auth login` 才会使用精简后的清单。

```text
docx:document
drive:drive
space:document:retrieve
sheets:spreadsheet
bitable:app
okr:okr
```

## 使用

直接对 Agent 说：

- “使用 kunlun-doc，搜索标题包含‘周报’的文档，有同名时让我选。”
- “找到名叫‘项目研发流程’的多维表格，列出其中的数据表。”
- “把这份草稿创建为昆仑云文档，读回核对后给我链接。”
- “把这篇文档中的‘每周检查一次’改成‘每天检查一次’，先给我看预览。”
- “在‘项目Workspace/新目录’下创建一篇周报，目录不存在就建好。”
- “使用 kunlun-tables，新建一篇项目台账文档，包含普通表格、电子表格和多维表格，并填入这份数据。”
- “在这篇文档里添加一条评论：请补充下周里程碑。”

也可直接运行 `kunlun-cli --help` 查看命令。[开发指南](https://github.com/lvshrd/kunlun_cli/blob/main/docs/DEVELOPMENT.md)包含源码复刻、命令参考、API 链接和扩展步骤。

`docs search --query "关键词"` 默认搜索本人可见的文档、电子表格、多维表格、文件、幻灯片和思维笔记。用 `--type bitable` 或 `--type sheet,file` 限定类型；`--exact` 筛选当前页完整标题，仍需检查 has_more 并按 next_offset/next_limit 翻页。Base/Sheet 结果分别提供 app_token/spreadsheet_token，可直接传给表格命令；同名资源需要消歧。普通文件、幻灯片和思维笔记目前仅支持发现。

`docs create --path` 从我的空间根目录逐层按名称精确匹配文件夹，同名多个时返回候选而不自动选择，缺失的目录会按顺序新建；`--dry-run` 会读取目录树并展示 `existing_folders` / `folders_to_create`，只做只读请求、不创建目录或文档。创建中途失败会返回已建目录 token，不回滚也不自动重试。

读取结果会提示复杂内容是否完整；未展开内容不能视为不存在。写入超时或失败后，应先读回确认，避免重复创建或追加。表格写后核对不提供原子并发保护。

## 配置与排障

默认配置与登录态保存在 `~/.kunlun-cli`，可用 `KUNLUN_CONFIG_DIR` 隔离应用。Secret 和 token 当前保存在本地文件中，不要提交配置目录或把凭证发到对话。未配置网页根地址时，操作结果可能只返回 ID。

用 `config show`、`auth status` 查看脱敏状态，`doctor` 联网诊断，`auth logout` 退出。报障请提供版本、发生时间和脱敏错误。CLI 帮助、提示和错误消息使用英文，文档内容保留原语言。

## 许可证

本项目采用 [MIT 许可证](https://github.com/lvshrd/kunlun_cli/blob/main/LICENSE)，版权署名为 lvshrd。
