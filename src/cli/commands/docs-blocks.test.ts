import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { saveUserSession } from "../../auth/session.ts"
import { defaultConfig, saveConfig, saveSecret } from "../../config/store.ts"
import { run } from "../program.ts"

const blocks = [
  { block_id: "dox_1", block_type: 1, children: ["h1", "p1", "p2"] },
  { block_id: "h1", parent_id: "dox_1", block_type: 3, heading1: { elements: [{ text_run: { content: "标题" } }] } },
  { block_id: "p1", parent_id: "dox_1", block_type: 2, text: { elements: [{ text_run: { content: "第一段" } }] } },
  { block_id: "p2", parent_id: "dox_1", block_type: 2, text: { elements: [{ text_run: { content: "第二段" } }] } },
]

test("docs blocks list 返回块 ID、类型与文本预览，支持 --type 过滤", async () => {
  await withApp(async invoke => {
    const result = await invoke(["docs", "blocks", "list", "--document", "dox_1", "--type", "text"], [meta(), page(blocks)])
    assert.equal(result.code, 0)
    assert.equal(result.payload.data.identity, "user")
    assert.equal(result.payload.data.block_count, 4)
    assert.equal(result.payload.data.returned_count, 2)
    assert.deepEqual(result.payload.data.items.map((item: any) => item.block_id), ["p1", "p2"])
    assert.equal(result.payload.data.items[0].text_preview, "第一段")
    assert.equal(result.payload.data.url, "https://docs.example.com/docx/dox_1")
    assert.equal(result.requests.length, 2)
  })
})

test("docs blocks delete 预览只读，执行发 DELETE 并读回核对", async () => {
  await withApp(async invoke => {
    const preview = await invoke(["docs", "blocks", "delete", "--document", "dox_1", "--block", "p1,p2", "--dry-run"], [meta(), page(blocks)])
    assert.equal(preview.code, 0)
    assert.equal(preview.payload.data.dry_run, true)
    assert.equal(preview.payload.data.revision, 9)
    assert.deepEqual(preview.payload.data.delete_ranges, [{ parent_id: "dox_1", start_index: 1, end_index: 3, block_ids: ["p1", "p2"] }])
    assert.ok(preview.requests.every((request: { init?: RequestInit }) => request.init?.method === "GET"))

    const after = [
      { ...blocks[0], children: ["h1"] },
      blocks[1],
    ]
    const done = await invoke(["docs", "blocks", "delete", "--document", "https://docs.example.com/docx/dox_1", "--block", "p1,p2", "--revision", "9"],
      [meta(), page(blocks), { data: { document_revision_id: 10 } }, meta(10), page(after)])
    assert.equal(done.code, 0)
    assert.equal(done.payload.data.verified, true)
    assert.equal(done.payload.data.revision_after, 10)
    assert.equal(done.payload.data.remaining_block_count, 2)
    const del = done.requests.find((request: { init?: RequestInit }) => request.init?.method === "DELETE")
    assert.equal(del?.url.pathname, "/open-apis/docx/v1/documents/dox_1/blocks/dox_1/children/batch_delete")
    assert.equal(del?.url.searchParams.get("document_revision_id"), "9")
    assert.equal(del?.url.searchParams.get("client_token"), done.payload.data.client_token)
    assert.deepEqual(JSON.parse(String(del?.init?.body)), { start_index: 1, end_index: 3 })
  })
})

test("docs blocks 参数错误与英文帮助", async () => {
  await withApp(async invoke => {
    for (const args of [
      ["blocks", "delete", "--document", "dox_1"],
      ["blocks", "delete", "--block", "p1"],
      ["blocks", "delete", "--document", "dox_1", "--block", "p1", "--allow-embedded=maybe"],
      ["blocks", "delete", "--document", "dox_1", "--block", "p1", "--revision", "-1"],
      ["blocks", "delete", "--document", "dox_1", "--block", "p1", "--unknown"],
      ["blocks", "list", "--document", "dox_1", "--type", "unknown"],
      ["blocks", "list", "--document", "dox_1", "--type", ""],
    ]) {
      const result = await invoke(["docs", ...args], [])
      assert.equal(result.code, 1, args.join(" "))
      assert.equal(result.payload.error.type, "usage")
      assert.doesNotMatch(result.payload.error.message, /\p{Script=Han}/u)
      assert.equal(result.requests.length, 0)
    }
    const help = await capture(() => run(["docs", "blocks", "--help"]))
    assert.equal(help.code, 0)
    assert.match(help.stdout, /docs blocks list/)
    assert.match(help.stdout, /docs blocks delete/)
    assert.doesNotMatch(help.stdout, /\p{Script=Han}/u)
  })
})

const meta = (revision = 9) => ({ code: 0, data: { document: { revision_id: revision } } })
const page = (items: unknown[]) => ({ code: 0, data: { items, has_more: false } })

async function capture(command: () => Promise<number>): Promise<{ code: number; stdout: string }> {
  const chunks: string[] = []
  const original = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => { chunks.push(Buffer.from(chunk).toString("utf8")); return true }) as typeof process.stdout.write
  try { return { code: await command(), stdout: chunks.join("") } } finally { process.stdout.write = original }
}

async function withApp(body: (invoke: (args: string[], responses: unknown[]) => Promise<any>) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "kunlun-blocks-test-"))
  const originalEnv = { ...process.env }
  const originalFetch = globalThis.fetch
  const originalWrite = process.stdout.write
  try {
    for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith("KUNLUN_")) delete process.env[key]
    process.env.KUNLUN_CONFIG_DIR = dir
    saveConfig(dir, { ...defaultConfig, appId: "cli_test", openBaseUrl: "https://open.example.com", webBaseUrl: "https://docs.example.com" })
    saveSecret(dir, "test-secret")
    saveUserSession(dir, { accessToken: "test-user-token", refreshToken: "", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: 0, openId: "ou_test", name: "test", scope: "docx:document" })
    await body(async (args, responses) => {
      const requests: Array<{ url: URL; init?: RequestInit }> = []
      globalThis.fetch = async (url, init) => {
        requests.push({ url: new URL(String(url)), init })
        assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer test-user-token")
        assert.ok(requests.length <= responses.length, "不应请求额外接口")
        return new Response(JSON.stringify(responses[requests.length - 1]), { status: 200 })
      }
      const chunks: string[] = []
      process.stdout.write = ((chunk: string | Uint8Array) => { chunks.push(Buffer.from(chunk).toString("utf8")); return true }) as typeof process.stdout.write
      try {
        const code = await run(args)
        return { code, payload: JSON.parse(chunks.join("")), requests }
      } finally { process.stdout.write = originalWrite }
    })
  } finally {
    globalThis.fetch = originalFetch
    process.stdout.write = originalWrite
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    rmSync(dir, { recursive: true, force: true })
  }
}
