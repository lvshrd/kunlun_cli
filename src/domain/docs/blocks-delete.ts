import { randomUUID } from "node:crypto"
import type { OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { isRecord, str } from "../../json.ts"
import { identifier, writeFailure } from "../table-common.ts"
import type { EmbeddedResource } from "./read.ts"
import { readDocument } from "./service.ts"

const textFields = [
  "page", "text", "heading1", "heading2", "heading3", "heading4", "heading5", "heading6", "heading7", "heading8", "heading9",
  "bullet", "ordered", "code", "quote", "todo", "callout",
] as const

const embeddedTypes = new Set([18, 30, 43])
const restrictedParentTypes = new Set([19, 25, 32])
const rootBlockType = 1
const previewLimit = 120

export interface BlockListItem {
  index: number
  block_id?: string
  block_type?: number
  parent_id?: string
  children: string[]
  text_preview?: string
  embedded_resource?: EmbeddedResource
}

export interface DeleteTarget {
  block_id: string
  block_type?: number
  parent_id: string
  index: number
  text_preview?: string
  embedded_kind?: EmbeddedResource["kind"]
}

export interface DeleteRange {
  parent_id: string
  start_index: number
  end_index: number
  block_ids: string[]
}

export interface DeletePlan {
  targets: DeleteTarget[]
  ranges: DeleteRange[]
  warnings: string[]
}

export async function listDocumentBlocks(
  api: OpenApi, token: string, documentId: string,
  options: { revision?: number; types?: number[] } = {},
): Promise<Record<string, unknown>> {
  const doc = await readDocument(api, token, documentId, { raw: true })
  if (options.revision !== undefined && options.revision !== doc.revision) {
    throw new CliError("conflict", "The document revision has changed; list blocks again before editing", undefined, {
      document_id: documentId, revision: doc.revision, expected_revision: options.revision,
    })
  }
  const resources = new Map<string, EmbeddedResource>()
  for (const resource of doc.resources) if (resource.block_id) resources.set(resource.block_id, resource)
  const raw = doc.raw_blocks ?? []
  const items: BlockListItem[] = raw.filter(isRecord).map((block, index) => {
    const id = str(block.block_id), preview = blockTextPreview(block), resource = id ? resources.get(id) : undefined
    return {
      index,
      ...(id ? { block_id: id } : {}),
      ...(typeof block.block_type === "number" ? { block_type: block.block_type } : {}),
      ...(str(block.parent_id) ? { parent_id: str(block.parent_id) } : {}),
      children: Array.isArray(block.children) ? block.children.filter((child): child is string => typeof child === "string") : [],
      ...(preview ? { text_preview: preview } : {}),
      ...(resource ? { embedded_resource: resource } : {}),
    }
  })
  const filtered = options.types?.length ? items.filter(item => item.block_type !== undefined && options.types!.includes(item.block_type)) : items
  return {
    document_id: documentId,
    revision: doc.revision,
    complete: doc.complete,
    block_count: items.length,
    returned_count: filtered.length,
    items: filtered,
    diagnostics: doc.diagnostics,
  }
}

export async function deleteDocumentBlocks(
  api: OpenApi, token: string, documentId: string,
  input: { blockIds: string[]; revision?: number; allowEmbedded?: boolean; dryRun?: boolean },
): Promise<Record<string, unknown>> {
  const snapshot = await readDocument(api, token, documentId, { raw: true })
  if (input.revision !== undefined && input.revision !== snapshot.revision) {
    throw new CliError("conflict", "The document revision has changed; list blocks again before deleting", undefined, {
      document_id: documentId, revision: snapshot.revision, expected_revision: input.revision,
    })
  }
  const plan = planBlockDelete({
    rawBlocks: snapshot.raw_blocks ?? [],
    resources: snapshot.resources,
    documentId,
    blockIds: input.blockIds,
    allowEmbedded: input.allowEmbedded,
  })
  if (input.dryRun) {
    return {
      document_id: documentId, dry_run: true, revision: snapshot.revision,
      targets: plan.targets, delete_ranges: plan.ranges, warnings: plan.warnings,
      verified: false, concurrency_protected: false,
    }
  }
  const base = `/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}`
  let currentRevision = snapshot.revision
  const completed: DeleteRange[] = []
  const clientTokens: string[] = []
  // Each batch_delete needs a fresh client_token: the server treats a repeated token as a replay and skips it.
  const failureTarget = () => ({
    document_id: documentId,
    client_token: clientTokens.at(-1),
    client_tokens: [...clientTokens],
    block_ids: input.blockIds,
    delete_ranges: plan.ranges,
    completed_ranges: completed,
  })
  try {
    for (const range of plan.ranges) {
      const clientToken = randomUUID()
      clientTokens.push(clientToken)
      const response = await api.call({
        method: "DELETE",
        path: `${base}/blocks/${encodeURIComponent(range.parent_id)}/children/batch_delete`,
        token,
        query: { document_revision_id: String(currentRevision), client_token: clientToken },
        body: { start_index: range.start_index, end_index: range.end_index },
      })
      completed.push(range)
      const data = isRecord(response) && isRecord(response.data) ? response.data : {}
      const returned = data.document_revision_id
      if (typeof returned === "number" && Number.isSafeInteger(returned) && returned >= 0) currentRevision = returned
    }
  } catch (err) {
    return writeFailure(err, failureTarget(), "write")
  }
  try {
    const after = await readDocument(api, token, documentId, { raw: true })
    verifyDeletion(snapshot.raw_blocks ?? [], plan, after.raw_blocks ?? [])
    return {
      document_id: documentId,
      dry_run: false,
      revision_before: snapshot.revision,
      revision_after: after.revision,
      deleted: plan.targets,
      delete_ranges: plan.ranges,
      client_token: clientTokens.at(-1),
      client_tokens: clientTokens,
      warnings: plan.warnings,
      verified: true,
      remaining_block_count: (after.raw_blocks ?? []).length,
      concurrency_protected: false,
    }
  } catch (err) {
    return writeFailure(err, failureTarget(), "verify")
  }
}

export function blockTextPreview(block: Record<string, unknown>, limit = previewLimit): string | undefined {
  for (const field of textFields) {
    const body = block[field]
    if (!isRecord(body) || !Array.isArray(body.elements)) continue
    const text = body.elements.map(element => isRecord(element) && isRecord(element.text_run) && typeof element.text_run.content === "string"
      ? element.text_run.content : "").join("")
    return text ? (text.length > limit ? `${text.slice(0, limit)}...` : text) : undefined
  }
  return undefined
}

export function planBlockDelete(input: {
  rawBlocks: unknown[]
  resources: EmbeddedResource[]
  documentId: string
  blockIds: string[]
  allowEmbedded?: boolean
}): DeletePlan {
  const raw = input.rawBlocks.filter(isRecord)
  const byId = new Map<string, Record<string, unknown>>()
  const parentChildren = new Map<string, string[]>()
  for (const block of raw) {
    const id = str(block.block_id)
    if (id) byId.set(id, block)
    const children = Array.isArray(block.children) ? block.children.filter((child): child is string => typeof child === "string") : undefined
    if (id && children) parentChildren.set(id, children)
  }
  const resources = new Map<string, EmbeddedResource>()
  for (const resource of input.resources) if (resource.block_id) resources.set(resource.block_id, resource)
  const parentOf = new Map<string, string>()
  for (const [parentId, children] of parentChildren) {
    for (const childId of children) if (!parentOf.has(childId)) parentOf.set(childId, parentId)
  }
  for (const block of raw) {
    const id = str(block.block_id), parent = str(block.parent_id)
    if (id && parent && !parentOf.has(id)) parentOf.set(id, parent)
  }

  const requested = input.blockIds.map(id => identifier(id, "block ID"))
  const uniqueIds = [...new Set(requested)]
  const warnings: string[] = []
  const targets: DeleteTarget[] = []
  for (const id of uniqueIds) {
    const block = byId.get(id)
    if (!block) throw new CliError("usage", `Block ${id} was not found in the document`, "Run docs blocks list --document <ID> to locate the current block IDs.")
    const type = typeof block.block_type === "number" ? block.block_type : undefined
    if (type === rootBlockType) throw new CliError("unsupported", "The document root block cannot be deleted")
    if (type === 32 || type === 25) throw new CliError("unsupported", `Block type ${type} cannot be deleted with this command`, "Table cells and grid columns are managed by the platform's structural operations.")
    const resource = resources.get(id)
    const isEmbedded = embeddedTypes.has(type ?? -1) || (resource && (resource.kind === "sheets" || resource.kind === "bitable" || resource.kind === "board"))
    if (isEmbedded && !input.allowEmbedded) {
      throw new CliError("unsupported", `Block ${id} embeds a ${resource?.kind ?? "resource"}; deleting it requires explicit confirmation`, "Pass --allow-embedded only after confirming whether the underlying Sheets/Base resource should be kept.")
    }
    if (isEmbedded) {
      warnings.push(`Deleting embedded ${resource?.kind ?? "resource"} block ${id} removes its reference from the document; verify separately whether the underlying resource still exists (not confirmed on this Kunlun deployment).`)
    }
    const parentId = parentOf.get(id) ?? input.documentId
    const siblings = parentChildren.get(parentId)
    if (!siblings) throw new CliError("incomplete", `Cannot determine the child position of block ${id}; the full block tree is required`, "Run docs blocks list to inspect the document structure before deleting.")
    const index = siblings.indexOf(id)
    if (index < 0) throw new CliError("incomplete", `Block ${id} is not listed among the children of its parent`, "Run docs blocks list to inspect the document structure before deleting.")
    const preview = blockTextPreview(block)
    targets.push({
      block_id: id,
      ...(type !== undefined ? { block_type: type } : {}),
      parent_id: parentId,
      index,
      ...(preview ? { text_preview: preview } : {}),
      ...(isEmbedded && resource ? { embedded_kind: resource.kind } : {}),
    })
  }
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const a = targets[i]!, b = targets[j]!
      if (isAncestorOf(a.block_id, b.block_id, parentOf) || isAncestorOf(b.block_id, a.block_id, parentOf)) {
        throw new CliError("unsupported", "Nested target blocks are not supported", "Delete the parent block only; its child blocks are removed together with it.")
      }
    }
  }

  const byParent = new Map<string, number[]>()
  for (const target of targets) {
    const list = byParent.get(target.parent_id) ?? []
    list.push(target.index)
    byParent.set(target.parent_id, list)
  }
  const ranges: DeleteRange[] = []
  for (const [parentId, indices] of byParent) {
    const sorted = [...new Set(indices)].sort((a, b) => a - b)
    const siblings = parentChildren.get(parentId)!
    const parentBlock = byId.get(parentId)
    const parentType = typeof parentBlock?.block_type === "number" ? parentBlock.block_type : undefined
    let start = sorted[0]!
    let end = start + 1
    const push = () => {
      if (parentType !== undefined && restrictedParentTypes.has(parentType) && end - start >= siblings.length) {
        throw new CliError("unsupported", `Cannot delete all child blocks of block ${parentId}`, "The platform does not allow emptying this container block.")
      }
      ranges.push({ parent_id: parentId, start_index: start, end_index: end, block_ids: siblings.slice(start, end) })
    }
    for (let i = 1; i < sorted.length; i++) {
      const next = sorted[i]!
      if (next <= end) end = next + 1
      else { push(); start = next; end = next + 1 }
    }
    push()
    const parentRanges = ranges.filter(range => range.parent_id === parentId)
    if (parentType === rootBlockType && parentRanges.reduce((total, range) => total + (range.end_index - range.start_index), 0) >= siblings.length) {
      warnings.push("This delete range removes all current content blocks from the document root.")
    }
  }
  // Delete higher indices first so lower indices in the same parent remain valid.
  ranges.sort((a, b) => b.start_index - a.start_index || a.parent_id.localeCompare(b.parent_id))
  return { targets, ranges, warnings }
}

function isAncestorOf(ancestorId: string, descendantId: string, parentOf: Map<string, string>): boolean {
  let current = parentOf.get(descendantId)
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true
    seen.add(current)
    current = parentOf.get(current)
  }
  return false
}

function blockIdsOf(blocks: unknown[]): string[] {
  return blocks.filter(isRecord).map(block => str(block.block_id)).filter((id): id is string => Boolean(id))
}

function descendantsOf(blockIds: string[], blocks: unknown[]): Set<string> {
  const parentOf = new Map<string, string>()
  for (const block of blocks.filter(isRecord)) {
    const id = str(block.block_id), parent = str(block.parent_id)
    if (id && parent) parentOf.set(id, parent)
    for (const child of Array.isArray(block.children) ? block.children : []) {
      if (typeof child === "string" && id && !parentOf.has(child)) parentOf.set(child, id)
    }
  }
  const removed = new Set(blockIds)
  let changed = true
  while (changed) {
    changed = false
    for (const [id, parent] of parentOf) {
      if (!removed.has(id) && removed.has(parent)) { removed.add(id); changed = true }
    }
  }
  removed.delete("")
  return removed
}

function isSubsequence(expected: string[], actual: string[]): boolean {
  let cursor = 0
  for (const id of actual) if (cursor < expected.length && id === expected[cursor]) cursor++
  return cursor === expected.length
}

function verifyDeletion(before: unknown[], plan: DeletePlan, after: unknown[]): void {
  const afterIds = new Set(blockIdsOf(after))
  const removedIds = new Set([...descendantsOf(plan.targets.map(target => target.block_id), before), ...plan.targets.map(target => target.block_id)])
  const stillPresent = plan.targets.filter(target => afterIds.has(target.block_id)).map(target => target.block_id)
  if (stillPresent.length > 0) throw new CliError("verification", `Target blocks are still present after deletion: ${stillPresent.join(", ")}`)
  const beforeIds = blockIdsOf(before)
  const expected = beforeIds.filter(id => !removedIds.has(id))
  const missing = expected.filter(id => !afterIds.has(id))
  const unexpected = [...afterIds].filter(id => !removedIds.has(id) && !expected.includes(id))
  if (missing.length || unexpected.length || !isSubsequence(expected, blockIdsOf(after))) {
    throw new CliError("verification", "Read-back found unexpected changes to non-target blocks after deletion", undefined, {
      missing_blocks: missing, unexpected_blocks: unexpected,
    })
  }
}
