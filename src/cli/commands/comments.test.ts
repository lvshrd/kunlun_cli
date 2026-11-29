import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { saveUserSession } from "../../auth/session.ts"
import { defaultConfig, saveConfig, saveSecret } from "../../config/store.ts"
import { run } from "../program.ts"

test("评论创建命令执行请求并输出归一化评论，dry-run 不联网", async () => {
  await withApp(async invoke => {
    const preview = await invoke(["docs", "comments", "create", "--file-token", "dox_1", "--text", "请确认", "--dry-run"], [])
    assert.equal(preview.code, 0)
    assert.equal(preview.payload.data.dry_run, true)
    assert.equal(preview.payload.data.text_length, 3)
    assert.equal(preview.requests.length, 0)

    const result = await invoke(["docs", "comments", "create", "--file-token", "dox_1", "--text", "请确认"], [{ code: 0, data: {
      comment_id: "c_1", user_id: "ou_1", is_solved: false,
      reply_list: { replies: [{ reply_id: "r_1", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text: "请确认" } }] } }] },
    } }])
    assert.equal(result.code, 0)
    assert.equal(result.payload.data.comment.comment_id, "c_1")
    assert.equal(result.payload.data.comment.text, "请确认")
    assert.equal(result.payload.data.document_url, "https://docs.example.com/docx/dox_1")
    assert.equal(result.requests.length, 1)
    assert.equal(result.requests[0]?.url.pathname, "/open-apis/drive/v1/files/dox_1/comments")
    assert.equal(result.requests[0]?.url.searchParams.get("file_type"), "docx")
    assert.deepEqual(JSON.parse(String(result.requests[0]?.init?.body)), { reply_list: { replies: [{ content: { elements: [{ type: "text_run", text_run: { text: "请确认" } }] } }] } })
  })
})

test("评论正文更新命令无需 reply id 且执行后读回核对", async () => {
  await withApp(async invoke => {
    const preview = await invoke(["docs", "comments", "update", "--file-token", "dox_1", "--comment", "c_1", "--text", "新内容", "--dry-run"], [])
    assert.equal(preview.code, 0)
    assert.equal(preview.payload.data.dry_run, true)
    assert.equal(preview.payload.data.text_length, 3)
    assert.equal(preview.requests.length, 0)

    const body = (text: string) => ({ code: 0, data: { comment_id: "c_1", user_id: "ou_1", is_solved: false, reply_list: { replies: [{ reply_id: "r_1", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text } }] } }] } } })
    const result = await invoke(["docs", "comments", "update", "--file-token", "dox_1", "--comment", "c_1", "--text", "新内容"], [
      body("旧内容"),
      { code: 0, data: {} },
      body("新内容"),
    ])
    assert.equal(result.code, 0)
    assert.deepEqual(result.payload.data, {
      identity: "user", fileToken: "dox_1", fileType: "docx",
      comment_id: "c_1", text: "新内容", verified: true,
    })
    assert.deepEqual(result.requests.map(request => request.url.pathname), [
      "/open-apis/drive/v1/files/dox_1/comments/c_1",
      "/open-apis/drive/v1/files/dox_1/comments/c_1/replies/r_1",
      "/open-apis/drive/v1/files/dox_1/comments/c_1",
    ])
    assert.equal(result.requests[1]?.url.searchParams.get("file_type"), "docx")
    assert.deepEqual(JSON.parse(String(result.requests[1]?.init?.body)), { content: { elements: [{ type: "text_run", text_run: { text: "新内容" } }] } })
  })
})

test("评论列表可用 --raw 返回局部评论引用字段", async () => {
  await withApp(async invoke => {
    const result = await invoke(["docs", "comments", "list", "--file-token", "dox_1", "--all", "--raw"], [
      { code: 0, data: { items: [{
        comment_id: "c_local", user_id: "ou_1", is_solved: false, is_whole: false, quote: "选中的文本",
        reply_list: { replies: [
          { reply_id: "r_1", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text: "局部评论" } }] } },
          { reply_id: "r_2", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text: "回复测试" } }] } },
        ] },
      }], has_more: false } },
    ])
    assert.equal(result.code, 0)
    assert.equal(result.payload.data.items[0].is_whole, false)
    assert.equal(result.payload.data.items[0].quote, "选中的文本")
    assert.equal(result.payload.data.items[0].text, "局部评论\n回复测试")
    assert.equal(result.payload.data.items[0].replies.length, 2)
    assert.equal(result.payload.data.items[0].raw.quote, "选中的文本")
    assert.equal(result.requests[0]?.url.searchParams.get("file_type"), "docx")
  })
})

test("解决与重开评论带读回核对，回复列表携带评论 ID", async () => {
  await withApp(async invoke => {
    const reopened = await invoke(["docs", "comments", "resolve", "--file-token", "dox_1", "--comment", "c_1", "--solved=false"], [
      { code: 0, data: {} },
      { code: 0, data: { comment_id: "c_1", user_id: "ou_1", is_solved: false, reply_list: { replies: [] } } },
    ])
    assert.equal(reopened.code, 0)
    assert.equal(reopened.payload.data.verified, true)
    assert.equal(reopened.payload.data.is_solved, false)
    assert.deepEqual(JSON.parse(String(reopened.requests[0]?.init?.body)), { is_solved: false })
    assert.equal(reopened.requests[1]?.url.pathname, "/open-apis/drive/v1/files/dox_1/comments/c_1")

    const replies = await invoke(["docs", "comments", "replies", "list", "--file-token", "dox_1", "--comment", "c_1"], [
      { code: 0, data: { items: [{ reply_id: "r_1", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text: "回复" } }] } }], has_more: false } },
    ])
    assert.equal(replies.code, 0)
    assert.equal(replies.payload.data.items[0].text, "回复")
    assert.equal(replies.payload.data.comment_id, "c_1")
  })
})

test("评论命令非法参数在联网前拒绝", async () => {
  await withApp(async invoke => {
    const cases = [
      ["comments", "create", "--text", "内容"],
      ["comments", "create", "--file-token", "dox_1", "--text", "内容", "--file-type", "mindnote"],
      ["comments", "create", "--file-token", "dox_1", "--text", "内容", "--content", "重复"],
      ["comments", "get", "--file-token", "dox_1"],
      ["comments", "replies", "delete", "--file-token", "dox_1", "--comment", "c_1"],
      ["comments", "list", "--file-token", "dox_1", "--page-size", "0"],
      ["comments", "list", "--file-token", "dox_1", "--unexpected", "x"],
    ]
    for (const args of cases) {
      const result = await invoke(["docs", ...args], [])
      assert.equal(result.code, 1, args.join(" "))
      assert.equal(result.payload.error.type, "usage")
      assert.equal(result.requests.length, 0)
    }
  })
})

test("创建文档可用 --folder-token 指定位置，未指定时落在个人根目录", async () => {
  await withApp(async invoke => {
    const inFolder = await invoke(["docs", "create", "--title", "周报", "--folder-token", "fld_1"], [
      { code: 0, data: { document: { document_id: "dox_9" } } },
    ])
    assert.equal(inFolder.code, 0)
    assert.equal(inFolder.payload.data.location, "folder")
    assert.equal(inFolder.payload.data.folder_token, "fld_1")
    assert.deepEqual(JSON.parse(String(inFolder.requests[0]?.init?.body)), { title: "周报", folder_token: "fld_1" })

    const atRoot = await invoke(["docs", "create", "--title", "周报", "--folder", "fld_2"], [
      { code: 0, data: { document: { document_id: "dox_10" } } },
    ])
    assert.equal(atRoot.payload.data.location, "folder")
    assert.equal(atRoot.payload.data.folder_token, "fld_2")

    const dryRun = await invoke(["docs", "create", "--title", "周报", "--dry-run"], [])
    assert.equal(dryRun.code, 0)
    assert.equal(dryRun.payload.data.location, "personal root")
    assert.equal(dryRun.requests.length, 0)

    const invalid = await invoke(["docs", "create", "--title", "周报", "--folder", "fld_1", "--folder-token", "fld_2"], [])
    assert.equal(invalid.code, 1)
    assert.equal(invalid.payload.error.type, "usage")
    assert.equal(invalid.requests.length, 0)
  })
})

interface InvocationResult {
  code: number
  payload: any
  requests: Array<{ url: URL; init?: RequestInit }>
}

async function withApp(body: (invoke: (args: string[], responses: unknown[]) => Promise<InvocationResult>) => Promise<void>, webBaseUrl = "https://docs.example.com/"): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "kunlun-comments-test-"))
  const originalEnv = { ...process.env }
  const originalFetch = globalThis.fetch
  const originalWrite = process.stdout.write
  try {
    for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith("KUNLUN_")) delete process.env[key]
    process.env.KUNLUN_CONFIG_DIR = dir
    saveConfig(dir, { ...defaultConfig, appId: "cli_test", openBaseUrl: "https://open.example.com", webBaseUrl })
    saveSecret(dir, "test-secret")
    saveUserSession(dir, { accessToken: "test-user-token", refreshToken: "", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: 0, openId: "ou_test", name: "test", scope: "drive:drive" })
    await body(async (args, responses) => {
      const requests: InvocationResult["requests"] = []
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
