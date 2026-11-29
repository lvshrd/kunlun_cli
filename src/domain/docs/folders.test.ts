import assert from "node:assert/strict"
import test from "node:test"
import type { CallRequest, OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { ensureFolderPath, normalizeFolderPath, resolveFolderPath } from "./folders.ts"

const root = "fld_root"
const files = (items: unknown[], more = false) => ({ code: 0, data: { files: items, has_more: more, next_page_token: more ? "next" : undefined } })
const folder = (name: string, token: string) => ({ type: "folder", name, token, url: `https://docs.example.com/drive/folder/${token}` })

function fakeApi(handler: (request: CallRequest) => unknown): { api: OpenApi; calls: CallRequest[] } {
  const calls: CallRequest[] = []
  return {
    calls,
    api: {
      async call(request) {
        calls.push(request)
        return handler(request)
      },
    },
  }
}

test("路径按我的空间根逐层精确匹配已有文件夹", async () => {
  const { api, calls } = fakeApi(request => {
    if (request.path.endsWith("/root_folder/meta")) return { code: 0, data: { token: root } }
    if (request.query?.folder_token === root) return files([folder("A", "fld_a"), { type: "docx", name: "A", token: "dox_a" }])
    if (request.query?.folder_token === "fld_a") return files([folder("B", "fld_b")])
    throw new Error(`unexpected ${request.path}`)
  })
  const plan = await resolveFolderPath(api, "token", "/A/B/")
  assert.equal(plan.folder_token, "fld_b")
  assert.deepEqual(plan.existing.map(item => item.token), ["fld_a", "fld_b"])
  assert.equal(plan.to_create.length, 0)
  assert.equal(calls.length, 3)
  assert.equal(calls[0]?.path, "/open-apis/drive/explorer/v2/root_folder/meta")
  assert.equal(calls[1]?.query?.folder_token, root)
  assert.equal(calls[2]?.query?.folder_token, "fld_a")
})

test("同名文件夹返回候选而不自动选择", async () => {
  const { api } = fakeApi(request => {
    if (request.path.endsWith("/root_folder/meta")) return { code: 0, data: { token: root } }
    return files([folder("A", "fld_a1"), folder("A", "fld_a2")])
  })
  await assert.rejects(
    () => resolveFolderPath(api, "token", "A"),
    (err: unknown) => err instanceof CliError && err.type === "ambiguous" && ((err.data as { candidates: unknown[] }).candidates.length === 2),
  )
})

test("缺失目录按层级顺序新建并返回每级 token", async () => {
  const { api, calls } = fakeApi(request => {
    if (request.path.endsWith("/root_folder/meta")) return { code: 0, data: { token: root } }
    if (request.query?.folder_token === root) return files([folder("A", "fld_a")])
    if (request.query?.folder_token === "fld_a") return files([])
    if (request.path.endsWith("/create_folder")) {
      const body = request.body as { name: string; folder_token: string }
      return { code: 0, data: { token: body.name === "C" ? "fld_c" : "fld_d" } }
    }
    throw new Error(`unexpected ${request.path}`)
  })
  const plan = await resolveFolderPath(api, "token", "A/C/D")
  assert.deepEqual(plan.existing.map(item => item.token), ["fld_a"])
  assert.deepEqual(plan.to_create.map(item => [item.name, item.depends_on]), [["C", undefined], ["D", 0]])

  const result = await ensureFolderPath(api, "token", "A/C/D")
  assert.equal(result.folder_token, "fld_d")
  assert.deepEqual(result.created.map(item => item.token), ["fld_c", "fld_d"])
  const writes = calls.filter(call => call.path.endsWith("/create_folder"))
  assert.deepEqual(writes.map(call => call.body), [
    { name: "C", folder_token: "fld_a" },
    { name: "D", folder_token: "fld_c" },
  ])
})

test("根目录缺失时创建请求使用空 folder_token", async () => {
  const { api, calls } = fakeApi(request => {
    if (request.path.endsWith("/root_folder/meta")) return { code: 0, data: { token: root } }
    if (request.path.endsWith("/create_folder")) return { code: 0, data: { token: "fld_new" } }
    return files([])
  })
  const result = await ensureFolderPath(api, "token", "新建目录")
  assert.equal(result.folder_token, "fld_new")
  const write = calls.find(call => call.path.endsWith("/create_folder"))
  assert.deepEqual(write?.body, { name: "新建目录", folder_token: "" })
})

test("中途建目录失败保留已完成 token 且不重试", async () => {
  let attempts = 0
  const { api } = fakeApi(request => {
    if (request.path.endsWith("/root_folder/meta")) return { code: 0, data: { token: root } }
    if (request.path.endsWith("/create_folder")) {
      attempts++
      if (attempts === 1) return { code: 0, data: { token: "fld_first" } }
      return { code: 1061001, msg: "internal error" }
    }
    return files([])
  })
  await assert.rejects(
    () => ensureFolderPath(api, "token", "第一层/第二层"),
    (err: unknown) => err instanceof CliError && err.type === "write_unknown" && ((err.data as { created_folders: unknown[] }).created_folders.length === 1),
  )
  assert.equal(attempts, 2)
})

test("非法路径在联网前拒绝", () => {
  assert.throws(() => normalizeFolderPath("   "), (err: unknown) => err instanceof CliError && err.type === "usage")
  assert.throws(() => normalizeFolderPath("A//B"), (err: unknown) => err instanceof CliError && err.type === "usage")
  assert.throws(() => normalizeFolderPath(Array.from({ length: 17 }, (_, i) => `L${i}`).join("/")), (err: unknown) => err instanceof CliError && err.type === "usage")
})
