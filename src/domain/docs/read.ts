import { isRecord, str } from "../../json.ts"
import { textFields } from "./markdown.ts"

export interface ReadDiagnostic {
  block_index: number
  block_id?: string
  block_type?: number
  element_index?: number
  element_type?: string
  reason: "unsupported_block" | "invalid_block" | "invalid_elements" | "unsupported_element" | "invalid_text" | "missing_child"
}

export interface BlockSummary {
  index: number
  block_id?: string
  block_type?: number
  parent_id?: string
  children: string[]
}

export interface EmbeddedResource {
  kind: "sheets" | "bitable" | "board" | "docx_table"
  block_id?: string
  token?: string
  spreadsheet_token?: string
  sheet_id?: string
  app_token?: string
  table_id?: string
  whiteboard_id?: string
}

function resourceOf(block: Record<string, unknown>): EmbeddedResource | undefined {
  const kind = block.block_type === 30 ? "sheets" : block.block_type === 18 ? "bitable" : block.block_type === 43 ? "board" : block.block_type === 31 ? "docx_table" : undefined
  if (!kind) return
  const body = block[kind === "sheets" ? "sheet" : kind === "docx_table" ? "table" : kind]
  const token = isRecord(body) ? str(body.token) : undefined
  const resource: EmbeddedResource = { kind, block_id: str(block.block_id), ...(token ? { token } : {}) }
  if (token && (kind === "sheets" || kind === "bitable")) {
    const index = token.lastIndexOf("_")
    if (index > 0 && index < token.length - 1 && /^[A-Za-z0-9_-]+$/.test(token)) {
      if (kind === "sheets") Object.assign(resource, { spreadsheet_token: token.slice(0, index), sheet_id: token.slice(index + 1) })
      else Object.assign(resource, { app_token: token.slice(0, index), table_id: token.slice(index + 1) })
    }
  }
  if (kind === "board" && token) resource.whiteboard_id = token
  return resource
}

// This is a text extraction contract, not a lossless rich-text export.
const fields = ["page", "text", "heading1", "heading2", "heading3", "heading4", "heading5", "heading6", "heading7", "heading8", "heading9", "bullet", "ordered", "code", "quote", "todo"] as const
const listTypes = new Set([12, 13, 17])

export function inspectBlocks(items: unknown[]): { markdown: string; diagnostics: ReadDiagnostic[]; blocks: BlockSummary[]; resources: EmbeddedResource[] } {
  const lines: string[] = []
  const diagnostics: ReadDiagnostic[] = []
  const blocks: BlockSummary[] = []
  const resources: EmbeddedResource[] = []
  const byId = new Map<string, Record<string, unknown>>()
  const orderedCounters = new Map<string, number>()
  for (const [index, item] of items.entries()) {
    const block = isRecord(item) ? item : {}
    const summary: BlockSummary = {
      index,
      ...(str(block.block_id) ? { block_id: str(block.block_id) } : {}),
      ...(typeof block.block_type === "number" ? { block_type: block.block_type } : {}),
      ...(str(block.parent_id) ? { parent_id: str(block.parent_id) } : {}),
      children: Array.isArray(block.children) ? block.children.filter((id): id is string => typeof id === "string") : [],
    }
    blocks.push(summary)
    if (summary.block_id) byId.set(summary.block_id, block)
    const resource = resourceOf(block)
    if (resource) resources.push(resource)
  }
  for (const [index, item] of items.entries()) {
    const block = isRecord(item) ? item : {}
    const blockId = str(block.block_id)
    const blockType = typeof block.block_type === "number" ? block.block_type : undefined
    const report = (detail: Omit<ReadDiagnostic, "block_index" | "block_id" | "block_type">) => {
      diagnostics.push({ block_index: index, block_id: blockId, block_type: blockType, ...detail })
    }
    if (!isRecord(item)) { report({ reason: "invalid_block" }); continue }
    // Older test/API responses can omit block_type; never infer a known type
    // when the platform explicitly declares an unsupported block type.
    const field = blockType === undefined
      ? fields.find((candidate) => Object.hasOwn(block, candidate))
      : textFields[blockType]
    if (blockType === 22) { lines.push("---"); continue }
    if (blockType === 34) continue
    if (!field) { report({ reason: "unsupported_block" }); continue }
    const body = block[field]
    if (!isRecord(body) || !Array.isArray(body.elements)) { report({ reason: "invalid_elements" }); continue }
    const text: string[] = []
    for (const [elementIndex, element] of body.elements.entries()) {
      if (!isRecord(element) || Object.keys(element).length === 0) {
        report({ reason: "unsupported_element", element_index: elementIndex, element_type: "unknown" })
        continue
      }
      for (const key of Object.keys(element)) {
        if (key !== "text_run") report({ reason: "unsupported_element", element_index: elementIndex, element_type: key })
      }
      if (Object.hasOwn(element, "text_run")) {
        const run = element.text_run
        if (!isRecord(run) || typeof run.content !== "string") report({ reason: "invalid_text", element_index: elementIndex, element_type: "text_run" })
        else text.push(markdownInline(run.content, isRecord(run.text_element_style) ? run.text_element_style : undefined))
      }
    }
    const content = text.join("")
    const depth = blockType !== undefined && listTypes.has(blockType) ? listDepth(block, byId) : 0
    const parentId = str(block.parent_id) ?? ""
    const inQuoteContainer = parentId && byId.get(parentId)?.block_type === 34
    const style = isRecord(body.style) ? body.style : {}
    let prefix = ""
    if (blockType === 1 || field === "page") prefix = "# "
    else if (blockType === 14 || field === "code") prefix = ""
    else if (blockType === 15 || field === "quote" || inQuoteContainer) prefix = "> "
    else if (blockType === 12 || field === "bullet") prefix = `${"  ".repeat(depth)}- `
    else if (blockType === 17 || field === "todo") prefix = `${"  ".repeat(depth)}${style.done === true ? "- [x] " : "- [ ] "}`
    else if (blockType === 13 || field === "ordered") {
      const key = `${parentId}:${depth}`
      const sequence = str(style.sequence)
      const explicit = sequence && /^\d+$/.test(sequence) ? Number(sequence) : undefined
      const counter = explicit !== undefined && Number.isSafeInteger(explicit) && explicit > 0
        ? explicit : (orderedCounters.get(key) ?? 0) + 1
      orderedCounters.set(key, counter)
      prefix = `${"  ".repeat(depth)}${counter}. `
    } else if (field.startsWith("heading")) {
      prefix = `${"#".repeat(Number(field.slice("heading".length)) || 1)} `
    }
    if (blockType === 14 || field === "code") {
      lines.push("```")
      if (content) lines.push(...content.split("\n"))
      lines.push("```")
    } else if (content) {
      lines.push(prefix + content)
    }
  }
  const ids = new Set(blocks.map((block) => block.block_id).filter(Boolean))
  for (const block of blocks) {
    if (block.children.some((id) => !ids.has(id))) diagnostics.push({
      block_index: block.index, block_id: block.block_id, block_type: block.block_type, reason: "missing_child",
    })
  }
  return { markdown: lines.join("\n"), diagnostics, blocks, resources }
}

function markdownInline(content: string, style: Record<string, unknown> | undefined): string {
  if (!content || !style) return content
  let text = content
  if (style.inline_code === true) text = `\`${text}\``
  if (style.bold === true) text = `**${text}**`
  if (style.italic === true) text = `*${text}*`
  if (style.strikethrough === true) text = `~~${text}~~`
  const link = isRecord(style.link) ? str(style.link.url) : undefined
  if (link) {
    let decoded = link
    try { decoded = decodeURIComponent(link) } catch { /* keep raw URL */ }
    text = `[${text}](${decoded})`
  }
  return text
}

function listDepth(block: Record<string, unknown>, byId: Map<string, Record<string, unknown>>): number {
  let depth = 0
  let current = str(block.parent_id)
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = byId.get(current)
    if (!parent || typeof parent.block_type !== "number" || !listTypes.has(parent.block_type)) break
    depth++
    current = str(parent.parent_id)
  }
  return depth
}
