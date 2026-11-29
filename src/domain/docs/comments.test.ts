import assert from "node:assert/strict"
import test from "node:test"
import type { CallRequest, OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { createComment, deleteReply, listComments, requireText, resolveComment, resolveTarget, updateComment, updateReply } from "./comments.ts"

const target = (kind: "read" | "write" = "read") => resolveTarget({ fileToken: "dox_1", fileType: undefined }, kind)

test("创建评论使用昆仑全文评论请求结构并抽出可读文本", async () => {
  const calls: CallRequest[] = []
  const api: OpenApi = {
    async call(request) {
      calls.push(request)
      return { code: 0, data: {
        comment_id: "c_1", user_id: "ou_1", is_solved: false, is_whole: true,
        reply_list: { replies: [{ reply_id: "r_1", user_id: "ou_1", content: { elements: [{ type: "text_run", text_run: { text: "请确认" } }] } }] },
      } }
    },
  }
  const comment = await createComment(api, "token", target("write"), "请确认")
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.method, "POST")
  assert.equal(calls[0]?.path, "/open-apis/drive/v1/files/dox_1/comments")
  assert.deepEqual(calls[0]?.query, { file_type: "docx" })
  assert.deepEqual(calls[0]?.body, { reply_list: { replies: [{ content: { elements: [{ type: "text_run", text_run: { text: "请确认" } }] } }] } })
  assert.equal(comment.comment_id, "c_1")
  assert.equal(comment.text, "请确认")
  assert.equal(comment.replies[0]?.reply_id, "r_1")
})

test("评论列表分页携带 file_type 与过滤条件并翻页", async () => {
  const calls: CallRequest[] = []
  const api: OpenApi = {
    async call(request) {
      calls.push(request)
      if (calls.length === 1) {
        return { code: 0, data: { items: [{ comment_id: "c_1", user_id: "ou_1", is_solved: false, reply_list: { replies: [] } }], has_more: true, page_token: "next" } }
      }
      return { code: 0, data: { items: [{ comment_id: "c_2", user_id: "ou_2", is_solved: true, reply_list: { replies: [] } }], has_more: false } }
    },
  }
  const result = await listComments(api, "token", target(), { all: true, pageSize: 10, isWhole: true, isSolved: false })
  assert.deepEqual(result.items.map(item => item.comment_id), ["c_1", "c_2"])
  assert.equal(result.complete, true)
  assert.equal(result.pages_read, 2)
  assert.equal(calls[0]?.query?.file_type, "docx")
  assert.equal(calls[0]?.query?.is_whole, "true")
  assert.equal(calls[0]?.query?.is_solved, "false")
  assert.equal(calls[0]?.query?.page_size, "10")
  assert.equal(calls[1]?.query?.page_token, "next")
})

test("解决评论写后读回不一致时返回 verification 而不是声称成功", async () => {
  const api: OpenApi = {
    async call(request) {
      if (request.method === "PATCH") return { code: 0, data: {} }
      return { code: 0, data: { comment_id: "c_1", user_id: "ou_1", is_solved: false, reply_list: { replies: [] } } }
    },
  }
  await assert.rejects(
    () => resolveComment(api, "token", target(), "c_1", true),
    (err: unknown) => err instanceof CliError && err.type === "verification" && (err.data as { comment_id: string }).comment_id === "c_1",
  )
})

test("评论正文更新自动定位首条 reply 并读回核对", async () => {
  const calls: CallRequest[] = []
  let stored = "旧内容"
  const api: OpenApi = {
    async call(request) {
      calls.push(request)
      if (request.method === "GET") {
        return {
          code: 0,
          data: {
            comment_id: "c_1",
            user_id: "ou_1",
            is_solved: false,
            reply_list: {
              replies: [{
                reply_id: "r_1",
                user_id: "ou_1",
                content: { elements: [{ type: "text_run", text_run: { text: stored } }] },
              }],
            },
          },
        }
      }
      stored = "新内容"
      return { code: 0, data: {} }
    },
  }
  const result = await updateComment(api, "token", target(), "c_1", "新内容")
  assert.deepEqual(result, { comment_id: "c_1", text: "新内容", verified: true })
  assert.deepEqual(calls.map(call => call.method), ["GET", "PUT", "GET"])
  assert.equal(calls[1]?.path, "/open-apis/drive/v1/files/dox_1/comments/c_1/replies/r_1")
  assert.deepEqual(calls[1]?.body, { content: { elements: [{ type: "text_run", text_run: { text: "新内容" } }] } })
})

test("评论正文更新在无 reply 或读回不一致时不声称成功", async () => {
  const empty: OpenApi = {
    async call() { return { code: 0, data: { comment_id: "c_1", user_id: "ou_1", is_solved: false, reply_list: { replies: [] } } } },
  }
  await assert.rejects(
    () => updateComment(empty, "token", target(), "c_1", "新内容"),
    (err: unknown) => err instanceof CliError && err.type === "not_found",
  )

  let calls = 0
  const mismatch: OpenApi = {
    async call(request) {
      calls++
      if (request.method === "PUT") return { code: 0, data: {} }
      return {
        code: 0,
        data: {
          comment_id: "c_1",
          user_id: "ou_1",
          is_solved: false,
          reply_list: {
            replies: [{
              reply_id: "r_1",
              user_id: "ou_1",
              content: { elements: [{ type: "text_run", text_run: { text: calls === 1 ? "旧内容" : "不一致" } }] },
            }],
          },
        },
      }
    },
  }
  await assert.rejects(
    () => updateComment(mismatch, "token", target(), "c_1", "新内容"),
    (err: unknown) => err instanceof CliError && err.type === "verification" && (err.data as { comment_id: string }).comment_id === "c_1",
  )
})

test("回复修改与删除使用评论下的 replies 路径", async () => {
  const calls: CallRequest[] = []
  const api: OpenApi = {
    async call(request) { calls.push(request); return { code: 0, data: {} } },
  }
  await updateReply(api, "token", target(), "c_1", "r_1", "新内容")
  await deleteReply(api, "token", target(), "c_1", "r_1")
  assert.equal(calls[0]?.method, "PUT")
  assert.equal(calls[0]?.path, "/open-apis/drive/v1/files/dox_1/comments/c_1/replies/r_1")
  assert.equal(calls[1]?.method, "DELETE")
  assert.equal(calls[1]?.path, "/open-apis/drive/v1/files/dox_1/comments/c_1/replies/r_1")
})

test("不支持的文档类型与空评论文本在网络前拒绝", () => {
  assert.throws(
    () => resolveTarget({ fileToken: "dox_1", fileType: "mindnote" }, "write"),
    (err: unknown) => err instanceof CliError && err.type === "usage",
  )
  assert.throws(
    () => requireText("   "),
    (err: unknown) => err instanceof CliError && err.type === "usage",
  )
})
