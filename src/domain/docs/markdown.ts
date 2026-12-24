export interface TextElementStyle {
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  underline?: boolean
  inline_code?: boolean
  link?: { url: string }
}

export interface TextElement {
  text_run: { content: string; text_element_style?: TextElementStyle }
}

export interface TextBody {
  elements: TextElement[]
  style?: {
    sequence?: string
    done?: boolean
    wrap?: boolean
    language?: number
  }
}

/** Flat DocX block payload accepted by the create-children API. Do not nest `children` inside it. */
export interface DocBlock {
  block_type: number
  text?: TextBody
  heading1?: TextBody
  heading2?: TextBody
  heading3?: TextBody
  heading4?: TextBody
  heading5?: TextBody
  heading6?: TextBody
  heading7?: TextBody
  heading8?: TextBody
  heading9?: TextBody
  bullet?: TextBody
  ordered?: TextBody
  code?: TextBody
  quote?: TextBody
  todo?: TextBody
  divider?: Record<string, never>
  quote_container?: Record<string, never>
}

export interface BlockNode {
  block: DocBlock
  children: BlockNode[]
}

export const textFields: Record<number, string> = {
  1: "page", 2: "text",
  3: "heading1", 4: "heading2", 5: "heading3", 6: "heading4", 7: "heading5",
  8: "heading6", 9: "heading7", 10: "heading8", 11: "heading9",
  12: "bullet", 13: "ordered", 14: "code", 15: "quote", 17: "todo",
}

const headingRe = /^ {0,3}(#{1,9})\s+(.+?)\s*#*\s*$/
const quoteRe = /^ {0,3}>\s?(.*)$/
const todoRe = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/
const bulletRe = /^(\s*)[-*+]\s+(.+)$/
const orderedRe = /^(\s*)(\d{1,9})([.)])\s+(.+)$/
const dividerRe = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const fenceRe = /^ {0,3}(`{3,}|~{3,})(.*)$/

export function textBody(content: string): TextBody {
  return { elements: [{ text_run: { content } }] }
}

export function parseInlineMarkdown(input: string): TextBody {
  const runs: Array<{ content: string; style: TextElementStyle }> = []
  const push = (content: string, style: TextElementStyle = {}) => {
    if (!content) return
    const last = runs[runs.length - 1]
    const key = JSON.stringify(style)
    if (last && JSON.stringify(last.style) === key) last.content += content
    else runs.push({ content, style })
  }
  const markers: Array<[string, TextElementStyle]> = [
    ["***", { bold: true, italic: true }],
    ["**", { bold: true }],
    ["__", { bold: true }],
    ["~~", { strikethrough: true }],
    ["*", { italic: true }],
    ["_", { italic: true }],
  ]
  let i = 0
  while (i < input.length) {
    const rest = input.slice(i)
    const char = rest[0]!
    if (char === "\\" && rest.length > 1 && /[\\`*_{}\[\]()#+\-.!~>]/.test(rest[1]!)) {
      push(rest[1]!)
      i += 2
      continue
    }
    if (char === "`") {
      const end = findClosing(input, i + 1, "`")
      if (end > i + 1) {
        push(input.slice(i + 1, end), { inline_code: true })
        i = end + 1
        continue
      }
    }
    if (char === "[") {
      const closeBracket = findClosing(input, i + 1, "]")
      if (closeBracket > i + 1 && input[closeBracket + 1] === "(") {
        const closeParen = findClosing(input, closeBracket + 2, ")")
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket)
          const url = input.slice(closeBracket + 2, closeParen).trim()
          if (/^(https?:\/\/|\/)/i.test(url)) {
            for (const element of parseInlineMarkdown(label).elements) {
              push(element.text_run.content, { ...element.text_run.text_element_style, link: { url: encodeURIComponent(url) } })
            }
            i = closeParen + 1
            continue
          }
        }
      }
    }
    let matched = false
    for (const [marker, style] of markers) {
      if (!rest.startsWith(marker)) continue
      const end = findClosing(input, i + marker.length, marker)
      if (end <= i + marker.length) continue
      for (const element of parseInlineMarkdown(input.slice(i + marker.length, end)).elements) {
        push(element.text_run.content, { ...element.text_run.text_element_style, ...style })
      }
      i = end + marker.length
      matched = true
      break
    }
    if (matched) continue
    push(char)
    i++
  }
  return { elements: runs.map(({ content, style }) => Object.keys(style).length === 0
    ? { text_run: { content } }
    : { text_run: { content, text_element_style: style } }) }
}

export function parseMarkdown(content: string): BlockNode[] {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")
  const roots: BlockNode[] = []
  const stack: Array<{ indent: number; key: string; node: BlockNode }> = []
  const orderedGroups = new Set<string>()
  const node = (block: DocBlock, children: BlockNode[] = []): BlockNode => ({ block, children })
  const resetLists = () => { stack.length = 0; orderedGroups.clear() }
  const currentItem = () => stack[stack.length - 1]

  const pushBlock = (block: DocBlock) => {
    resetLists()
    roots.push(node(block))
  }
  const pushListItem = (block: DocBlock, indent: number, ordered: boolean, start: number) => {
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop()
    const parent = currentItem()
    const groupKey = `${parent?.key ?? "root"}/${indent}`
    if (ordered) {
      const sequence = orderedGroups.has(groupKey) ? "auto" : (start === 1 ? "1" : String(start))
      orderedGroups.add(groupKey)
      const body = textFieldOf(block)
      if (body) body.style = { sequence }
    }
    const siblings = parent ? parent.node.children : roots
    const item = node(block)
    const key = `${groupKey}[${siblings.length}]`
    siblings.push(item)
    stack.push({ indent, key, node: item })
  }
  const appendContinuation = (line: string) => {
    const body = textFieldOf(currentItem()?.node.block)
    if (!body) return
    const last = body.elements[body.elements.length - 1]
    if (last) last.text_run.content += `\n${line.trim()}`
    else body.elements.push({ text_run: { content: line.trim() } })
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    if (!line.trim()) { resetLists(); continue }

    const fence = fenceRe.exec(line)
    if (fence) {
      const marker = fence[1]!
      const char = marker[0]!
      const minLength = marker.length
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        const closing = lines[i] ?? ""
        if (new RegExp(`^ {0,3}${char === "`" ? "`" : "~"}{${minLength},}\\s*$`).test(closing)) break
        codeLines.push(closing)
        i++
      }
      pushBlock({ block_type: 14, code: { elements: [{ text_run: { content: codeLines.join("\n") } }], style: { wrap: true } } })
      continue
    }

    const divider = dividerRe.exec(line)
    if (divider) { pushBlock({ block_type: 22, divider: {} }); continue }

    const heading = headingRe.exec(line)
    if (heading) {
      const level = heading[1]!.length
      pushBlock(makeTextBlock(2 + level, parseInlineMarkdown(heading[2]!)))
      continue
    }

    if (quoteRe.test(line)) {
      resetLists()
      while (i < lines.length) {
        const quoted = quoteRe.exec(lines[i] ?? "")
        if (!quoted) break
        if (quoted[1]!.trim()) pushBlock({ block_type: 15, quote: parseInlineMarkdown(quoted[1]!) })
        i++
      }
      i--
      continue
    }

    const todo = todoRe.exec(line)
    if (todo) {
      const body = parseInlineMarkdown(todo[3]!)
      body.style = { done: todo[2]!.toLowerCase() === "x" }
      pushListItem({ block_type: 17, todo: body }, indentWidth(todo[1]!), false, 1)
      continue
    }
    const bullet = bulletRe.exec(line)
    if (bullet) {
      pushListItem({ block_type: 12, bullet: parseInlineMarkdown(bullet[2]!) }, indentWidth(bullet[1]!), false, 1)
      continue
    }
    const ordered = orderedRe.exec(line)
    if (ordered) {
      pushListItem({ block_type: 13, ordered: parseInlineMarkdown(ordered[4]!) }, indentWidth(ordered[1]!), true, Number(ordered[2]))
      continue
    }

    const active = currentItem()
    if (active && /^[ \t]{2,}\S/.test(line) && !headingRe.test(line.trim()) && !quoteRe.test(line.trim())) {
      appendContinuation(line)
      continue
    }

    pushBlock({ block_type: 2, text: parseInlineMarkdown(line.trim()) })
  }
  return roots
}

export function flattenNodes(nodes: BlockNode[]): DocBlock[] {
  const blocks: DocBlock[] = []
  const visit = (items: BlockNode[]) => {
    for (const item of items) {
      blocks.push(item.block)
      visit(item.children)
    }
  }
  visit(nodes)
  return blocks
}

function findClosing(input: string, start: number, marker: string): number {
  for (let i = start; i <= input.length - marker.length; i++) {
    if (input[i] === "\\") { i++; continue }
    if (!input.startsWith(marker, i)) continue
    if (marker === "_" && i > 0 && /[\p{L}\p{N}]/u.test(input[i - 1]!)) continue
    return i
  }
  return -1
}

function indentWidth(raw: string): number {
  let width = 0
  for (const char of raw) width += char === "\t" ? 4 : 1
  return width
}

function makeTextBlock(type: number, body: TextBody): DocBlock {
  const field = textFields[type]
  if (!field) throw new Error(`Unsupported text block type: ${type}`)
  return { block_type: type, [field]: body }
}

function textFieldOf(block: DocBlock | undefined): TextBody | undefined {
  if (!block) return undefined
  const field = textFields[block.block_type]
  return field ? (block as unknown as Record<string, TextBody | undefined>)[field] : undefined
}
