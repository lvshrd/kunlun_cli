import assert from "node:assert/strict"
import test from "node:test"
import { inspectBlocks } from "./read.ts"

test("embedded resources expose adapter targets without claiming their content was read", () => {
  const result = inspectBlocks([
    { block_id: "s", block_type: 30, sheet: { token: "sht_with_underscore_sheet1" } },
    { block_id: "b", block_type: 18, bitable: { token: "base1_tbl1" } },
    { block_id: "w", block_type: 43, board: { token: "board1" } },
    { block_id: "t", block_type: 31, table: {} },
    { block_id: "bad", block_type: 30, sheet: { token: "malformed" } },
  ])
  assert.equal(result.resources[0]?.spreadsheet_token, "sht_with_underscore")
  assert.equal(result.resources[0]?.sheet_id, "sheet1")
  assert.equal(result.resources[1]?.table_id, "tbl1")
  assert.equal(result.resources[2]?.whiteboard_id, "board1")
  assert.equal(result.resources[3]?.kind, "docx_table")
  assert.equal(result.resources[4]?.spreadsheet_token, undefined)
  assert.equal(result.diagnostics.length, 5)
  assert.equal(result.markdown, "")
})

test("混合段落、未知块、表格与容器：保留关系并逐块报告省略", () => {
  const result = inspectBlocks([
    { block_id: "root", block_type: 1, children: ["text", "unknown", "table"], page: { elements: [{ text_run: { content: "文档" } }] } },
    { block_id: "text", parent_id: "root", block_type: 2, text: { elements: [{ text_run: { content: "正文" } }] } },
    { block_id: "unknown", parent_id: "root", block_type: 999, text: { elements: [{ text_run: { content: "忽略" } }] } },
    { block_id: "table", parent_id: "root", block_type: 31, children: ["cell"] },
    { block_id: "cell", parent_id: "table", block_type: 32, children: ["cell-text"] },
    { block_id: "cell-text", parent_id: "cell", block_type: 2, text: { elements: [{ text_run: { content: "单元格文本" } }] } },
  ])
  assert.equal(result.markdown, "# 文档\n正文\n单元格文本")
  assert.deepEqual(result.diagnostics.map((item) => item.block_id), ["unknown", "table", "cell"])
  assert.equal(result.blocks[5]?.parent_id, "cell")
  assert.deepEqual(result.blocks[3]?.children, ["cell"])
})

test("同一文本块混有提及和公式时，保留文本仍报告每项省略", () => {
  const result = inspectBlocks([{ block_id: "mixed", block_type: 2, text: { elements: [
    { text_run: { content: "已知文本" } },
    { mention_user: { user_id: "user" } },
    { text_run: { content: "结尾" }, equation: { content: "x" } },
  ] } }])
  assert.equal(result.markdown, "已知文本结尾")
  assert.deepEqual(result.diagnostics.map((item) => [item.element_index, item.element_type]), [[1, "mention_user"], [2, "equation"]])
})

test("空段落正常；未知块、无效文本和缺失子块均有定位诊断", () => {
  const result = inspectBlocks([
    { block_type: 2, text: { elements: [] } },
    null,
    { block_id: "unknown", block_type: 999, text: { elements: [{ text_run: { content: "不能误认支持" } }] } },
    { block_id: "bad-body", block_type: 2, text: {} },
    { block_id: "bad-text", block_type: 2, text: { elements: [{ text_run: { content: 123 } }, null] } },
    { block_id: "parent", block_type: 1, page: { elements: [] }, children: ["missing"] },
  ])
  assert.equal(result.markdown, "")
  assert.deepEqual(result.diagnostics.map((item) => item.reason), ["invalid_block", "unsupported_block", "invalid_elements", "invalid_text", "unsupported_element", "missing_child"])
  assert.equal(result.diagnostics[1]?.block_id, "unknown")
  assert.equal(result.diagnostics[5]?.block_index, 5)
})

test("纯文本、三级标题与样式段的文本完整提取", () => {
  const result = inspectBlocks([1, 2, 3, 4, 5].map((type, i) => ({
    block_type: type,
    [["page", "text", "heading1", "heading2", "heading3"][i]!]: { elements: [
      { text_run: { content: "内容", text_element_style: { bold: true } } },
      { text_run: { content: "结尾" } },
    ] },
  })))
  assert.equal(result.markdown, "# **内容**结尾\n**内容**结尾\n# **内容**结尾\n## **内容**结尾\n### **内容**结尾")
  assert.deepEqual(result.diagnostics, [])
})

test("原生列表、引用、待办、代码块与分割线还原为 Markdown", () => {
  const result = inspectBlocks([
    { block_id: "root", block_type: 1, children: ["h4", "b1", "b2", "o1", "o2", "q", "t", "c", "d"], page: { elements: [{ text_run: { content: "文档" } }] } },
    { block_id: "h4", parent_id: "root", block_type: 6, heading4: { elements: [{ text_run: { content: "四级" } }] } },
    { block_id: "b1", parent_id: "root", block_type: 12, bullet: { elements: [{ text_run: { content: "无序" } }] } },
    { block_id: "b2", parent_id: "b1", block_type: 12, bullet: { elements: [{ text_run: { content: "子项" } }] } },
    { block_id: "o1", parent_id: "root", block_type: 13, ordered: { elements: [{ text_run: { content: "第一" } }], style: { sequence: "1" } } },
    { block_id: "o2", parent_id: "root", block_type: 13, ordered: { elements: [{ text_run: { content: "第二" } }], style: { sequence: "auto" } } },
    { block_id: "q", parent_id: "root", block_type: 15, quote: { elements: [{ text_run: { content: "引用", text_element_style: { italic: true } } }] } },
    { block_id: "t", parent_id: "root", block_type: 17, todo: { elements: [{ text_run: { content: "完成" } }], style: { done: true } } },
    { block_id: "c", parent_id: "root", block_type: 14, code: { elements: [{ text_run: { content: "a = 1\nb = 2" } }] } },
    { block_id: "d", parent_id: "root", block_type: 22, divider: {} },
  ])
  assert.equal(result.markdown, [
    "# 文档",
    "#### 四级",
    "- 无序",
    "  - 子项",
    "1. 第一",
    "2. 第二",
    "> *引用*",
    "- [x] 完成",
    "```", "a = 1", "b = 2", "```",
    "---",
  ].join("\n"))
  assert.deepEqual(result.diagnostics, [])
})

test("行内样式与链接还原；引用容器子块按引用输出", () => {
  const result = inspectBlocks([
    { block_id: "root", block_type: 1, children: ["p", "qc"], page: { elements: [] } },
    { block_id: "p", parent_id: "root", block_type: 2, text: { elements: [
      { text_run: { content: "粗", text_element_style: { bold: true } } },
      { text_run: { content: "斜", text_element_style: { italic: true } } },
      { text_run: { content: "删", text_element_style: { strikethrough: true } } },
      { text_run: { content: "码", text_element_style: { inline_code: true } } },
      { text_run: { content: "站", text_element_style: { link: { url: "https%3A%2F%2Fexample.com%2Fa" } } } },
    ] } },
    { block_id: "qc", parent_id: "root", block_type: 34, quote_container: {}, children: ["qt"] },
    { block_id: "qt", parent_id: "qc", block_type: 2, text: { elements: [{ text_run: { content: "容器内" } }] } },
  ])
  assert.equal(result.markdown, "**粗***斜*~~删~~`码`[站](https://example.com/a)\n> 容器内")
  assert.deepEqual(result.diagnostics, [])
})
