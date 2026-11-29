import type { OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { isRecord, str } from "../../json.ts"
import { dataOf, identifier, readPages, type PageOptions } from "../table-common.ts"

export const readableFileTypes = ["doc", "docx", "sheet", "file", "slides"] as const
export const creatableFileTypes = ["doc", "docx"] as const

export type ReadableFileType = typeof readableFileTypes[number]
export type CreatableFileType = typeof creatableFileTypes[number]

export interface CommentTarget {
  fileToken: string
  fileType: ReadableFileType
}

export interface Reply {
  reply_id: string
  user_id: string
  text: string
  create_time?: number
  update_time?: number
  image_token?: string[]
}

export interface Comment {
  comment_id: string
  user_id: string
  text: string
  is_solved: boolean
  is_whole?: boolean
  quote?: string
  create_time?: number
  update_time?: number
  replies: Reply[]
  has_more_replies: boolean
  next_reply_page_token?: string
  raw?: Record<string, unknown>
}

export interface CommentTargetInput {
  fileToken: string | undefined
  fileType: string | undefined
}

export function resolveTarget(input: CommentTargetInput, kind: "read" | "write" = "read"): CommentTarget {
  if (!input.fileToken) throw new CliError("usage", "Missing --file-token", "Use the cloud document token or the document ID returned by docs create")
  const fileToken = identifier(input.fileToken, "file token")
  const allowed: readonly string[] = kind === "write" ? creatableFileTypes : readableFileTypes
  const fileType = input.fileType ?? "docx"
  if (!allowed.includes(fileType)) {
    throw new CliError("usage", `Unsupported --file-type: ${fileType}`, `Supported values: ${allowed.join(", ")}`)
  }
  return { fileToken, fileType: fileType as ReadableFileType }
}

export function requireText(text: string | undefined): string {
  if (text === undefined || text.trim().length === 0) {
    throw new CliError("usage", "Missing comment text", "Provide --text, --file, or --stdin")
  }
  return text
}

export function requireId(value: string | undefined, name: string): string {
  if (!value) throw new CliError("usage", `Missing ${name}`)
  return identifier(value, name.replace(/^--/, ""))
}

function commentsPath(target: CommentTarget): string {
  return `/open-apis/drive/v1/files/${encodeURIComponent(target.fileToken)}/comments`
}

function commentPath(target: CommentTarget, commentId: string): string {
  return `${commentsPath(target)}/${encodeURIComponent(commentId)}`
}

function repliesPath(target: CommentTarget, commentId: string): string {
  return `${commentPath(target, commentId)}/replies`
}

function typeQuery(target: CommentTarget): Record<string, string> {
  return { file_type: target.fileType }
}

function textElement(text: string): Record<string, unknown>[] {
  return [{ type: "text_run", text_run: { text } }]
}

function replyBody(text: string): Record<string, unknown> {
  return { content: { elements: textElement(text) } }
}

function elementText(element: unknown): string {
  if (!isRecord(element)) return ""
  if (element.type === "text_run" && isRecord(element.text_run)) return str(element.text_run.text) ?? ""
  return ""
}

export function replyText(reply: unknown): string {
  if (!isRecord(reply)) return ""
  const content = isRecord(reply.content) ? reply.content : {}
  const elements = Array.isArray(content.elements) ? content.elements : []
  return elements.map(elementText).filter(Boolean).join("")
}

export function normalizeReply(raw: unknown): Reply {
  const item = isRecord(raw) ? raw : {}
  const reply: Reply = {
    reply_id: str(item.reply_id) ?? "",
    user_id: str(item.user_id) ?? "",
    text: replyText(item),
  }
  if (typeof item.create_time === "number") reply.create_time = item.create_time
  if (typeof item.update_time === "number") reply.update_time = item.update_time
  const extra = isRecord(item.extra) ? item.extra : {}
  if (Array.isArray(extra.image_list) && extra.image_list.every(value => typeof value === "string")) {
    reply.image_token = extra.image_list as string[]
  }
  return reply
}

export function normalizeComment(raw: unknown, options: { includeRaw?: boolean } = {}): Comment {
  const item = isRecord(raw) ? raw : {}
  const replyList = isRecord(item.reply_list) ? item.reply_list : {}
  const replies = Array.isArray(replyList.replies) ? replyList.replies.map(normalizeReply) : []
  const comment: Comment = {
    comment_id: str(item.comment_id) ?? "",
    user_id: str(item.user_id) ?? "",
    text: replies.map(reply => reply.text).filter(Boolean).join("\n"),
    is_solved: item.is_solved === true,
    replies,
    has_more_replies: replyList.has_more === true,
  }
  if (typeof item.is_whole === "boolean") comment.is_whole = item.is_whole
  const quote = str(item.quote)?.trim()
  if (quote) comment.quote = quote
  if (typeof item.create_time === "number") comment.create_time = item.create_time
  if (typeof item.update_time === "number") comment.update_time = item.update_time
  const next = str(replyList.page_token)?.trim()
  if (comment.has_more_replies && next) comment.next_reply_page_token = next
  if (options.includeRaw) comment.raw = item
  return comment
}

function commentOf(body: unknown, options: { includeRaw?: boolean } = {}): Comment {
  const data = dataOf(body)
  return normalizeComment(isRecord(data.comment) ? data.comment : data, options)
}

export async function listComments(
  api: OpenApi,
  token: string,
  target: CommentTarget,
  options: PageOptions & { isWhole?: boolean; isSolved?: boolean; includeRaw?: boolean } = {},
): Promise<{ items: Comment[]; has_more: boolean; next_page_token: string | null; complete: boolean; pages_read: number }> {
  const extra: Record<string, string> = {}
  if (options.isWhole !== undefined) extra.is_whole = String(options.isWhole)
  if (options.isSolved !== undefined) extra.is_solved = String(options.isSolved)
  const result = await readPages(async query => api.call({
    method: "GET",
    path: commentsPath(target),
    token,
    query: { ...typeQuery(target), ...extra, ...query },
  }), options, 100)
  return {
    items: result.items.map(item => normalizeComment(item, { includeRaw: options.includeRaw })),
    has_more: result.has_more,
    next_page_token: result.next_page_token ?? null,
    complete: result.complete,
    pages_read: result.pages_read,
  }
}

export async function getComment(api: OpenApi, token: string, target: CommentTarget, commentId: string, options: { includeRaw?: boolean } = {}): Promise<Comment> {
  return commentOf(await api.call({
    method: "GET",
    path: commentPath(target, commentId),
    token,
    query: typeQuery(target),
  }), options)
}

export async function updateComment(
  api: OpenApi,
  token: string,
  target: CommentTarget,
  commentId: string,
  text: string,
): Promise<{ comment_id: string; text: string; verified: boolean }> {
  const before = await getComment(api, token, target, commentId)
  const replyId = before.replies[0]?.reply_id
  if (!replyId) {
    throw new CliError("not_found", "Comment has no reply to update", "Inspect the comment before retrying; the comment may be empty or unavailable.", { comment_id: commentId })
  }
  await updateReply(api, token, target, commentId, replyId, text)
  const after = await getComment(api, token, target, commentId)
  if (after.replies[0]?.text !== text) {
    throw new CliError("verification", "The comment update was not confirmed by read-back", "Inspect the comment before retrying; no automatic retry was performed.", {
      comment_id: commentId, expected: text, actual: after.replies[0]?.text ?? null,
    })
  }
  return { comment_id: commentId, text, verified: true }
}

export async function createComment(api: OpenApi, token: string, target: CommentTarget, text: string, options: { includeRaw?: boolean } = {}): Promise<Comment> {
  return commentOf(await api.call({
    method: "POST",
    path: commentsPath(target),
    token,
    query: typeQuery(target),
    body: { reply_list: { replies: [replyBody(text)] } },
  }), options)
}

export async function resolveComment(api: OpenApi, token: string, target: CommentTarget, commentId: string, solved: boolean): Promise<{ comment_id: string; is_solved: boolean; verified: boolean }> {
  await api.call({
    method: "PATCH",
    path: commentPath(target, commentId),
    token,
    query: typeQuery(target),
    body: { is_solved: solved },
  })
  const current = await getComment(api, token, target, commentId)
  if (current.is_solved !== solved) {
    throw new CliError("verification", "The comment resolution was not confirmed by read-back", "Inspect the comment before retrying; the state change may not have been applied.", {
      comment_id: commentId, is_solved: current.is_solved, requested: solved,
    })
  }
  return { comment_id: commentId, is_solved: solved, verified: true }
}

export async function listReplies(
  api: OpenApi,
  token: string,
  target: CommentTarget,
  commentId: string,
  options: PageOptions = {},
): Promise<{ items: Reply[]; has_more: boolean; next_page_token: string | null; complete: boolean; pages_read: number }> {
  const result = await readPages(async query => api.call({
    method: "GET",
    path: repliesPath(target, commentId),
    token,
    query: { ...typeQuery(target), ...query },
  }), options, 100)
  return { ...result, next_page_token: result.next_page_token ?? null, items: result.items.map(normalizeReply) }
}

export async function updateReply(api: OpenApi, token: string, target: CommentTarget, commentId: string, replyId: string, text: string): Promise<{ comment_id: string; reply_id: string; text: string }> {
  await api.call({
    method: "PUT",
    path: `${repliesPath(target, commentId)}/${encodeURIComponent(replyId)}`,
    token,
    query: typeQuery(target),
    body: replyBody(text),
  })
  return { comment_id: commentId, reply_id: replyId, text }
}

export async function deleteReply(api: OpenApi, token: string, target: CommentTarget, commentId: string, replyId: string): Promise<{ comment_id: string; reply_id: string; deleted: boolean }> {
  await api.call({
    method: "DELETE",
    path: `${repliesPath(target, commentId)}/${encodeURIComponent(replyId)}`,
    token,
    query: typeQuery(target),
  })
  return { comment_id: commentId, reply_id: replyId, deleted: true }
}
