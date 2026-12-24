# 文档命令参考

安装后用 `kunlun-cli`，源码开发才用 `node src/main.ts`。长正文使用 UTF-8 文件，`--file`、`--content`、`--stdin` 只能选一个。

| 任务 | 命令 |
| --- | --- |
| 本地模板 | `kunlun-cli docs template --output ./草稿.md`，不覆盖已有文件 |
| 创建预览 | `kunlun-cli docs create --title "标题" --file ./草稿.md [--path "项目/子目录"] [--folder-token <token>] --dry-run` |
| 创建 | 上述命令去掉 --dry-run；不传位置时 `location: personal root`，传 `--path` 时缺失目录按顺序新建 |
| 搜索候选 | `kunlun-cli docs search --query "关键词" [--type doc,sheet,bitable,file,slides,mindnote] [--exact] [--limit 20] [--offset 0]`，仅 user |
| 按完整标题读取 | `kunlun-cli docs read --name "完整标题"`，完整候选中唯一匹配 docx 才读取 |
| 读取 | `kunlun-cli docs read --document <ID或docx链接>` |
| 读取并查看原始块 | 上述命令加 `--raw`；默认仅返回文本、诊断和块关系 |
| 追加 | `kunlun-cli docs append --document <ID> --file ./补充.md`，支持 --dry-run |
| 精确修改预览 | `kunlun-cli docs edit --document <ID> --find "原文" --replace "新文" --dry-run` |
| 执行修改 | 去掉 --dry-run，并传入预览返回的 `--revision <版本>` |
| 列出块及 ID | `kunlun-cli docs blocks list --document <ID或docx链接> [--type text,heading3] [--revision <N>]` |
| 删除块预览 | `kunlun-cli docs blocks delete --document <ID或docx链接> --block <id1,id2> [--revision <N>] [--allow-embedded] --dry-run` |
| 执行删除块 | 去掉 --dry-run；按 block_id 反查父块与索引，合并相邻区间、降序调用 `batch_delete`，删后读回核对非目标块未变 |
| 创建并嵌入表格 | `kunlun-cli docs tables create --document <ID> --type native|sheet|bitable [--title <小节>]` |
| 读取原生普通表格 | `kunlun-cli docs tables read --document <ID> --table <block_id>` |
| 修改原生表格文字 | `kunlun-cli docs tables write --document <ID> --table <block_id> --file <values.json> [--revision <N>] [--dry-run]` |
| 列出评论 | `kunlun-cli docs comments list --file-token <document_id> [--file-type docx] [--all] [--page-size N] [--page-token T] [--is-whole] [--is-solved] [--raw]` |
| 读取评论 | `kunlun-cli docs comments get --file-token <document_id> --comment <comment_id> [--raw]` |
| 添加全文评论 | `kunlun-cli docs comments create --file-token <document_id> --text "内容" [--dry-run]`；长文本用 `--file` 或 `--stdin` |
| 修改评论正文 | `kunlun-cli docs comments update --file-token <document_id> --comment <comment_id> --text "新内容" [--dry-run]`；自动定位首条 reply，无需 `--reply`，执行后读回核对 `verified` |
| 解决或重开评论 | `kunlun-cli docs comments resolve --file-token <document_id> --comment <comment_id> [--solved=false] [--dry-run]` |
| 列出回复 | `kunlun-cli docs comments replies list --file-token <document_id> --comment <comment_id> [--all] [--page-size N]` |
| 修改回复 | `kunlun-cli docs comments replies update --file-token <document_id> --comment <comment_id> --reply <reply_id> --text "新内容" [--dry-run]` |
| 删除回复 | `kunlun-cli docs comments replies delete --file-token <document_id> --comment <comment_id> --reply <reply_id> [--dry-run]` |

创建和追加的预览只处理本地正文，不能证明权限可用。修改预览会读取云端定位文本，但不写入；执行时带回预览 revision 可检查版本变化，不把预览本身当作锁定文档。

`--path` 相对"我的空间"根目录，按 `/` 或 `\` 分段，逐层做完整名称精确匹配；同名多个返回 `error.type: ambiguous` 与候选，不自动选择。缺失目录及之后所有层级都会新建，创建顺序自上而下；中途失败时 `data.created_folders` 保留已建 token，不回滚、不重试。`--dry-run` 配合 `--path` 会读取目录树（`reads_performed: true`），返回 `existing_folders`、`folders_to_create` 和预计的 `folder_token`，但不创建任何目录或文档；纯本地正文预览则 `reads_performed: false`。`--path`、`--folder-token`、`--folder` 三者互斥。创建文件夹需要默认授权中的 `drive:drive`，旧登录态须重新 `auth login`。

评论命令的 `--file-token` 可直接使用 `docs create` 返回的 document_id。`--file-type` 默认 `docx`；新增评论只接受 `doc`/`docx`，列取、读取、解决状态和回复操作还接受 `sheet`/`file`/`slides`。评论输出把每条 reply 的 `text_run` 文本拼成可读 `text`，并保留 `is_whole`、`quote`（局部评论引用的原文）、`replies`；不保真 at、链接、图片等元素，`--raw` 才返回平台原始评论对象。创建、修改、删除、解决均支持 `--dry-run` 离线预览；`resolve` 执行后会读回核对 `verified`，不一致时按失败处理。平台没有提供新增回复接口，因此 CLI 不能新建线程回复；可以列出、修改、删除已有回复，也可以新增和修改全文评论（`docs comments update` 自动改首条 reply，用户无需接触 reply_id）。

编辑要求在单个纯文本 run 的普通段落、一至九级标题、列表项、引用、待办或代码块内唯一匹配，不能跨 run，不支持空替换或批量替换。无法完整读取时拒绝编辑。修改后读回核对；网络错误不盲目重试。

文档输入应为实际 docx ID / 链接，wiki 链接未解析。创建默认归属本人并落在个人云空间根目录；`--path` 按名称解析我的空间内目录，`--folder-token` 仅接受字母、数字、下划线和连字符且可能指向共享空间，属于高级入口；分享仍由资源权限决定。

只有名称时先搜索；默认请求全部六种类型，`--type` 接受上述枚举的逗号分隔子集（使用 bitable 而非 base，doc 而非 docx；doc 同时覆盖旧/新版文档）。候选返回 token/type/title/owner_id，明确 docx 附 document_id、bitable 附 app_token、sheet 附 spreadsheet_token、file 附 file_token。未知类型保留原始 token/type，不猜 ID。

配置 web_base_url 后，仅 docx 候选附 URL；doc/sheet/bitable/file/slides/mindnote 及未知类型不生成未核实的网页路由，仍保留 token/type 和已支持的资源 ID。仅当返回候选含 docx 且未配置 web_base_url 时，warnings 包含配置提示，否则为 []。发现文件不代表支持文件下载或正文读取。

`--exact` 对查询与候选标题均去掉前后空格后，在当前页比较完整标题；返回的原始 title 不修改。不做模糊匹配，也不自动遍历所有页；`--exact=false` 可关闭。total 是上游未经过精确标题过滤的总数，scanned_count 是本页原始候选数，returned_count 是本页返回数；has_more/next_offset/next_limit 均依据未过滤的上游结果，不能用 items.length 推算下一页。items=[] 且 has_more=true 仍需继续翻页。搜索范围是本人可见资源，不是仅本人所有。

相近名称或同名需消歧。`read --name` 与 `--document` 互斥，--name 不支持 bot；固定查询 doc 类（含 doc/docx）首批最多 50 条候选，has_more=true 时返回 incomplete 及候选，不自动选第一条。完整标题比较去掉两端空格；唯一匹配仍须为 docx 才能读取。排查时用 `docs search --query <关键词> --type doc`；表格与文件使用各自类型的搜索，不把其 token 当作 DocX ID。

```sh
kunlun-cli docs search --query "项目研发流程" --type bitable --exact
kunlun-cli bitable tables --app <搜索返回的app_token>
kunlun-cli docs search --query "预算" --type sheet,file
kunlun-cli sheets info --spreadsheet <搜索返回的spreadsheet_token>
```

搜索 limit 为 1～50、offset 非负，offset + limit 必须小于 200。下一页同时传 next_offset 和 next_limit；search_window_exhausted=true 表示有更多数据但已到接口窗口上限，需要缩小关键词。空结果、权限错误和响应异常分别处理；不扩大当前版本固定权限。后台与实际接口仍需真实环境验收。


Markdown 正文写入会转换为昆仑原生块：一至九级标题（`heading1`~`heading9`）、引用（`quote`）、有序编号列表（`ordered`，自动续号或指定起始编号）、无序列表（`bullet`）、缩进嵌套列表、待办（`todo`）、代码块（`code`）、分割线（`divider`），以及行内加粗、斜体、删除线、行内代码和链接；嵌套列表通过父块 ID 逐层写入。表格不会从 Markdown 自动转换，但可通过 `docs tables` 专用命令创建并嵌入，三类表格的完整初始化及验收流程见[创建含三类表格的文档](../../kunlun-tables/references/create-with-tables.md)。图片、截图、多栏和复杂富文本样式尚未封装；全文读取为文本提取契约，不保证样式、链接之外元素的保真导出。整篇文档删除、移动、重命名尚无快捷命令；正文块删除仅接受明确的 block_id，不支持按自然语言文本直接删除，删除嵌入引用需 `--allow-embedded` 且底层资源影响待实测确认。

读取先获取文档 revision，所有页固定该版本。原有 markdown / block_count 字段保留，新增：

- `pagination_complete`：分页是否取完；最多 20 页，缺失或重复游标、无效响应、中途请求失败均以非零退出及 `error.type: incomplete` 返回部分结果，data.reason 说明原因。
- `content_complete`：已取回块的文本内容是否均在当前支持范围内呈现，不承诺样式、链接等格式保真。
- `complete`：上述两项同时为 true。成功退出也必须检查此字段，不能把部分 Markdown 当全文。
- `revision` / `pages_read`：固定文档版本、已读取页数。
- `diagnostics`：省略或异常的 block_index / block_id / block_type、可用的 element_index / element_type，以及 reason。索引从 0 开始；缺失子块也会报告。
- `blocks`：轻量结构，包含 index、可用的 block_id / block_type / parent_id、children。容器中提取到部分子文本，不代表表格结构或整个容器完整。
- `raw_blocks`：仅 `--raw` 时返回原始块；失败时同样只包含已获取部分。
