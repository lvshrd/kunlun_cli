import assert from "node:assert/strict"
import test from "node:test"
import type { OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { deleteDocumentBlocks, listDocumentBlocks, planBlockDelete } from "./blocks-delete.ts"

const paragraph = (id: string, content: string, parent = "dox_1") => ({
  block_id: id, parent_id: parent, block_type: 2,
  text: { elements: [{ text_run: { content } }] },
})

function sampleBlocks() {
  return [
    { block_id: "dox_1", block_type: 1, children: ["h1", "p1", "p2", "p3", "p4", "s1"] },
    { block_id: "h1", parent_id: "dox_1", block_type: 3, heading1: { elements: [{ text_run: { content: "操作规程" } }] } },
    paragraph("p1", "第一段"),
    paragraph("p2", "第二段"),
    paragraph("p3", "第三段"),
    paragraph("p4", "第四段"),
    { block_id: "s1", parent_id: "dox_1", block_type: 30, sheet: { token: "sht_1_sheet1" } },
  ]
}

function mockApi(initial: unknown[], options: { failDelete?: boolean; corruptVerify?: boolean } = {}) {
  let blocks = structuredClone(initial) as Array<Record<string, any>>
  let revision = 9
  const seenTokens = new Set<string>()
  const calls: Array<{ method: string; path: string; query?: Record<string, string>; body?: any }> = []
  const api: OpenApi = {
    async call(request) {
      calls.push({ method: request.method, path: request.path, query: request.query, body: request.body })
      if (request.method === "GET" && request.path.endsWith("/blocks")) return { data: { items: blocks, has_more: false } }
      if (request.method === "GET") return { data: { document: { revision_id: revision } } }
      if (request.method === "DELETE") {
        if (options.failDelete) throw new CliError("network", "Kunlun request failed: timeout")
        const clientToken = request.query?.client_token
        if (clientToken && seenTokens.has(clientToken)) return { data: { document_revision_id: revision, client_token: clientToken } }
        if (clientToken) seenTokens.add(clientToken)
        const parentId = request.path.split("/blocks/")[1]!.split("/")[0]!
        const parent = blocks.find(block => block.block_id === parentId)
        const body = request.body as { start_index?: number; end_index?: number } | undefined
        const start = body?.start_index, end = body?.end_index
        if (!parent || !Array.isArray(parent.children) || !Number.isInteger(start) || !Number.isInteger(end)) {
          throw new CliError("api", "invalid delete request")
        }
        const removed = parent.children.slice(start, end)
        parent.children = [...parent.children.slice(0, start), ...parent.children.slice(end)]
        blocks = blocks.filter(block => !removed.includes(block.block_id))
        revision++
        if (options.corruptVerify) {
          blocks.push(paragraph("unexpected", "并发新增"))
          parent.children.push("unexpected")
        }
        return { data: { document_revision_id: revision, client_token: request.query?.client_token } }
      }
      throw new Error(`Unexpected ${request.method} ${request.path}`)
    },
  }
  return { api, calls }
}

test("按 block_id 合并相邻区间并按降序生成删除请求", () => {
  const plan = planBlockDelete({
    rawBlocks: sampleBlocks(), resources: [], documentId: "dox_1",
    blockIds: ["p1", "p3", "p2", "p1"],
  })
  assert.deepEqual(plan.targets.map(target => target.block_id), ["p1", "p3", "p2"])
  assert.equal(plan.targets[0]?.text_preview, "第一段")
  assert.deepEqual(plan.ranges, [{ parent_id: "dox_1", start_index: 1, end_index: 4, block_ids: ["p1", "p2", "p3"] }])
  assert.deepEqual(plan.warnings, [])
})

test("拒绝根块、单元格、嵌入引用、嵌套目标与清空受限容器", () => {
  const base = { rawBlocks: sampleBlocks(), resources: [], documentId: "dox_1" }
  assert.throws(() => planBlockDelete({ ...base, blockIds: ["dox_1"] }), /root block cannot be deleted/)
  assert.throws(() => planBlockDelete({ ...base, blockIds: ["s1"] }), /requires explicit confirmation/)
  assert.throws(() => planBlockDelete({ ...base, blockIds: ["missing"] }), /was not found/)
  const withCell = [
    ...sampleBlocks(),
    { block_id: "tbl", parent_id: "dox_1", block_type: 31, children: ["cell"] },
    { block_id: "cell", parent_id: "tbl", block_type: 32, children: ["cell-p"] },
    paragraph("cell-p", "单元格", "cell"),
  ]
  assert.throws(() => planBlockDelete({ ...base, rawBlocks: withCell, blockIds: ["cell"] }), /cannot be deleted/)
  const withContainer = [
    { ...sampleBlocks()[0], children: [...(sampleBlocks()[0] as any).children, "callout"] },
    ...sampleBlocks().slice(1),
    { block_id: "callout", parent_id: "dox_1", block_type: 19, children: ["inner"] },
    paragraph("inner", "提示", "callout"),
  ]
  assert.throws(() => planBlockDelete({ ...base, rawBlocks: withContainer, blockIds: ["callout", "inner"] }), /Nested target blocks/)
  assert.throws(() => planBlockDelete({ ...base, rawBlocks: withContainer, blockIds: ["inner"] }), /Cannot delete all child blocks/)
  const allowed = planBlockDelete({ ...base, blockIds: ["s1"], allowEmbedded: true })
  assert.equal(allowed.targets[0]?.block_type, 30)
  assert.match(allowed.warnings[0]!, /Deleting embedded/)
})

test("删除预览只读，执行按降序调用 batch_delete 并读回核对", async () => {
  const dry = mockApi(sampleBlocks())
  const preview = await deleteDocumentBlocks(dry.api, "token", "dox_1", { blockIds: ["p2", "p4"], dryRun: true })
  assert.equal(preview.dry_run, true)
  assert.equal(preview.revision, 9)
  assert.equal(preview.verified, false)
  assert.deepEqual((preview.delete_ranges as any[]).map(range => range.start_index), [4, 2])
  assert.ok(dry.calls.every(call => call.method === "GET"))
  assert.equal(dry.calls.length, 2)

  const run = mockApi(sampleBlocks())
  const deleted = await deleteDocumentBlocks(run.api, "token", "dox_1", { blockIds: ["p2", "p4"] })
  assert.equal(deleted.verified, true)
  assert.equal(deleted.revision_before, 9)
  assert.equal(deleted.revision_after, 11)
  assert.equal(deleted.remaining_block_count, 5)
  const deletes = run.calls.filter(call => call.method === "DELETE")
  assert.equal(deletes.length, 2)
  assert.deepEqual(deletes.map(call => call.body), [
    { start_index: 4, end_index: 5 },
    { start_index: 2, end_index: 3 },
  ])
  assert.equal(deletes[0]?.path, "/open-apis/docx/v1/documents/dox_1/blocks/dox_1/children/batch_delete")
  assert.equal(deletes[0]?.query?.document_revision_id, "9")
  assert.equal(deletes[1]?.query?.document_revision_id, "10")
  assert.notEqual(deletes[0]?.query?.client_token, deletes[1]?.query?.client_token)
  assert.equal(deletes[1]?.query?.client_token, deleted.client_token)
  assert.deepEqual(deleted.client_tokens, [deletes[0]?.query?.client_token, deletes[1]?.query?.client_token])
  for (const token of deleted.client_tokens as string[]) assert.match(token, /^[0-9a-f-]{36}$/)
})

test("版本冲突、写入失败与读回异常分别保留诊断且不做盲目重试", async () => {
  const conflict = mockApi(sampleBlocks())
  await assert.rejects(() => deleteDocumentBlocks(conflict.api, "token", "dox_1", { blockIds: ["p1"], revision: 8 }),
    (err: unknown) => err instanceof CliError && err.type === "conflict")
  assert.equal(conflict.calls.length, 2)

  const failed = mockApi(sampleBlocks(), { failDelete: true })
  await assert.rejects(() => deleteDocumentBlocks(failed.api, "token", "dox_1", { blockIds: ["p1", "p2"] }),
    (err: unknown) => {
      if (!(err instanceof CliError) || err.type !== "write_unknown") return false
      const data = err.data as Record<string, unknown>
      return data.document_id === "dox_1" && typeof data.client_token === "string"
        && Array.isArray(data.block_ids) && data.outcome_unknown === true
    })
  assert.equal(failed.calls.filter(call => call.method === "DELETE").length, 1)

  const corrupt = mockApi(sampleBlocks(), { corruptVerify: true })
  await assert.rejects(() => deleteDocumentBlocks(corrupt.api, "token", "dox_1", { blockIds: ["p1"] }),
    (err: unknown) => err instanceof CliError && err.type === "verification" && (err.data as Record<string, unknown>).write_completed === true)
})

test("块列表输出类型过滤、文本预览、嵌入资源与版本冲突", async () => {
  const api = mockApi(sampleBlocks())
  const listed = await listDocumentBlocks(api.api, "token", "dox_1", { types: [3, 30] })
  assert.equal(listed.block_count, 7)
  assert.equal(listed.returned_count, 2)
  assert.equal((listed.items as any[])[0]?.text_preview, "操作规程")
  assert.equal((listed.items as any[])[1]?.embedded_resource?.kind, "sheets")
  await assert.rejects(() => listDocumentBlocks(api.api, "token", "dox_1", { revision: 1 }),
    (err: unknown) => err instanceof CliError && err.type === "conflict")
})
