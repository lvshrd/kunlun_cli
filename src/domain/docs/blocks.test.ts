import assert from "node:assert/strict"
import test from "node:test"
import { blocksToMarkdown, chunk, contentToBlocks, parseInlineMarkdown, parseMarkdown } from "./blocks.ts"

test("把 Markdown 标题和段落转成云文档块", () => {
  const blocks = contentToBlocks("# 周报\r\n\r\n## 进展\r\n完成登录\r\n### 下一步\r\n联调授权")
  assert.deepEqual(blocks.map((block) => block.block_type), [3, 4, 2, 5, 2])
  assert.equal(blocks[0]?.heading1?.elements[0]?.text_run.content, "周报")
  assert.equal(blocks[2]?.text?.elements[0]?.text_run.content, "完成登录")
})

test("把云文档块还原成 Markdown", () => {
  const markdown = blocksToMarkdown([
    { page: { elements: [{ text_run: { content: "周报" } }] } },
    { heading2: { elements: [{ text_run: { content: "进展" } }] } },
    { text: { elements: [{ text_run: { content: "完成" } }, { text_run: { content: "登录" } }] } },
  ])
  assert.equal(markdown, "# 周报\n## 进展\n完成登录")
})

test("按 50 块分批", () => {
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]])
})

test("标题、无序/有序列表与嵌套生成昆仑原生块", () => {
  const nodes = parseMarkdown("# 周报\n\n## 进展\n- 第一项\n  - 子项\n1. 步骤一\n2. 步骤二\n\n- [x] 已完成\n- [ ] 待办")
  assert.deepEqual(nodes.map((node) => node.block.block_type), [3, 4, 12, 13, 13, 17, 17])
  assert.equal(nodes[0]?.block.heading1?.elements[0]?.text_run.content, "周报")
  assert.equal(nodes[1]?.block.heading2?.elements[0]?.text_run.content, "进展")
  assert.equal(nodes[2]?.block.bullet?.elements[0]?.text_run.content, "第一项")
  assert.equal(nodes[2]?.children[0]?.block.bullet?.elements[0]?.text_run.content, "子项")
  assert.equal(nodes[3]?.block.ordered?.style?.sequence, "1")
  assert.equal(nodes[4]?.block.ordered?.style?.sequence, "auto")
  assert.deepEqual(nodes[3]?.children, [])
  assert.equal(nodes[5]?.block.todo?.style?.done, true)
  assert.equal(nodes[6]?.block.todo?.style?.done, false)
})

test("引用、代码块、分割线和行内样式生成原生块", () => {
  const nodes = parseMarkdown("> 引用第一行\n> 引用第二行\n\n```js\nconst a = 1\nconst b = 2\n```\n\n---\n\n**粗体** *斜体* ~~删除~~ `代码` [站点](https://example.com/a)")
  assert.deepEqual(nodes.map((node) => node.block.block_type), [15, 15, 14, 22, 2])
  assert.equal(nodes[0]?.block.quote?.elements[0]?.text_run.content, "引用第一行")
  assert.equal(nodes[2]?.block.code?.elements[0]?.text_run.content, "const a = 1\nconst b = 2")
  assert.deepEqual(nodes[2]?.block.code?.style, { wrap: true })
  assert.deepEqual(nodes[4]?.block.text?.elements
    .map((element) => element.text_run.text_element_style)
    .filter((style) => style !== undefined), [
    { bold: true },
    { italic: true },
    { strikethrough: true },
    { inline_code: true },
    { link: { url: "https%3A%2F%2Fexample.com%2Fa" } },
  ])
})

test("行内样式解析保留纯文本与转义", () => {
  assert.deepEqual(parseInlineMarkdown("普通文本").elements, [{ text_run: { content: "普通文本" } }])
  assert.deepEqual(parseInlineMarkdown("a\\*b").elements, [{ text_run: { content: "a*b" } }])
  assert.equal(parseInlineMarkdown("***粗斜***").elements[0]?.text_run.text_element_style?.bold, true)
  assert.equal(parseInlineMarkdown("***粗斜***").elements[0]?.text_run.text_element_style?.italic, true)
})

test("原生块树还原为 Markdown 与输入语义一致", () => {
  const markdown = "# 标题\n## 小节\n> 备注\n- 项目一\n  - 子项目\n1. 步骤一\n2. 步骤二\n- [x] 完成\n```\nconst a = 1\n```\n---\n**粗体** [站点](https://example.com/a)"
  const flat: unknown[] = []
  const rootId = "root"
  flat.push({ block_id: rootId, block_type: 1, children: [] as string[], page: { elements: [{ text_run: { content: "标题" } }] } })
  let seq = 0
  const attach = (nodes: ReturnType<typeof parseMarkdown>, parentId: string) => {
    for (const item of nodes) {
      const id = `b${++seq}`
      flat.push({ ...item.block, block_id: id, parent_id: parentId, children: [] as string[] })
      ;(flat.find((entry) => (entry as { block_id?: string }).block_id === parentId) as { children: string[] }).children.push(id)
      if (item.children.length) attach(item.children, id)
    }
  }
  attach(parseMarkdown(markdown.split("\n").slice(1).join("\n")), rootId)
  assert.equal(blocksToMarkdown(flat), markdown)
})
