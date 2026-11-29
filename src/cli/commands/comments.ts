import { getBotToken } from "../../auth/tenant.ts"
import { getUserToken } from "../../auth/user.ts"
import {
  createComment,
  getComment,
  listComments,
  listReplies,
  requireId,
  requireText,
  resolveComment,
  resolveTarget,
  updateComment,
  updateReply,
  deleteReply,
  type CommentTarget,
} from "../../domain/docs/comments.ts"
import { documentUrl } from "../../domain/docs/search.ts"
import { CliError } from "../../errors.ts"
import { printOk } from "../../output/envelope.ts"
import { requireApp } from "../../runtime.ts"
import type { PageOptions } from "../../domain/table-common.ts"
import { boolFlag, strFlag } from "../args.ts"
import { readBody } from "../content.ts"
import { identityOf } from "./api.ts"
import type { Invocation, Route } from "../route.ts"

export function commentsRoutes(): Route[] {
  return [
    { path: ["docs", "comments", "list"], summary: "List cloud document comments; --file-token <token> [--file-type docx] [--all] [--page-size N] [--page-token T] [--is-whole] [--is-solved]", run: list },
    { path: ["docs", "comments", "get"], summary: "Get one comment and its replies; --file-token <token> --comment <id> [--file-type docx] [--raw]", run: get },
    { path: ["docs", "comments", "create"], summary: "Create a whole-document comment; --file-token <token> --text <text> [--file-type docx] [--dry-run]", run: create },
    { path: ["docs", "comments", "update"], summary: "Update comment text without a reply ID; --file-token <token> --comment <id> --text <text> [--file-type docx] [--dry-run]", run: edit },
    { path: ["docs", "comments", "resolve"], summary: "Resolve or reopen a comment; --file-token <token> --comment <id> [--solved=false] [--dry-run]", run: resolve },
    { path: ["docs", "comments", "replies", "list"], summary: "List replies of a comment; --file-token <token> --comment <id> [--all] [--page-size N] [--page-token T]", run: listReply },
    { path: ["docs", "comments", "replies", "update"], summary: "Update reply text; --file-token <token> --comment <id> --reply <id> --text <text> [--dry-run]", run: update },
    { path: ["docs", "comments", "replies", "delete"], summary: "Delete a reply; --file-token <token> --comment <id> --reply <id> [--dry-run]", run: remove },
  ]
}

async function list(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "page-size", "page-token", "as"], ["all", "is-whole", "is-solved", "raw"])
  noPositionals(invocation, "docs comments list")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const options = pageOptions(invocation)
  const identity = identityOf(invocation)
  const app = requireApp()
  const result = await listComments(app.client, await tokenFor(app, identity), target, {
    ...options,
    isWhole: boolFlag(invocation.flags, "is-whole") ? true : invocation.flags["is-whole"] === false ? false : undefined,
    isSolved: boolFlag(invocation.flags, "is-solved") ? true : invocation.flags["is-solved"] === false ? false : undefined,
    includeRaw: boolFlag(invocation.flags, "raw"),
  })
  printOk({ identity, ...target, ...result })
}

async function get(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "as"], ["raw", "dry-run"])
  noPositionals(invocation, "docs comments get")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity: identityOf(invocation), ...target, comment_id: commentId })
    return
  }
  const identity = identityOf(invocation)
  const app = requireApp()
  const comment = await getComment(app.client, await tokenFor(app, identity), target, commentId, { includeRaw: boolFlag(invocation.flags, "raw") })
  printOk({ identity, ...target, comment })
}

async function create(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "text", "content", "file", "as"], ["stdin", "dry-run"])
  noPositionals(invocation, "docs comments create")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") }, "write")
  const text = commentText(invocation)
  const identity = identityOf(invocation)
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity, ...target, text_length: text.length })
    return
  }
  const app = requireApp()
  const comment = await createComment(app.client, await tokenFor(app, identity), target, text)
  printOk({
    identity,
    ...target,
    comment,
    ...(target.fileType === "docx" && app.config.webBaseUrl ? { document_url: documentUrl(app.config.webBaseUrl, target.fileToken) } : {}),
  })
}

async function edit(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "text", "content", "file", "as"], ["stdin", "dry-run"])
  noPositionals(invocation, "docs comments update")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  const text = commentText(invocation)
  const identity = identityOf(invocation)
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity, ...target, comment_id: commentId, text_length: text.length })
    return
  }
  const app = requireApp()
  const result = await updateComment(app.client, await tokenFor(app, identity), target, commentId, text)
  printOk({ identity, ...target, ...result })
}

async function resolve(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "as"], ["solved", "dry-run"])
  noPositionals(invocation, "docs comments resolve")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  const solved = invocation.flags.solved === undefined || boolFlag(invocation.flags, "solved")
  const identity = identityOf(invocation)
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity, ...target, comment_id: commentId, is_solved: solved })
    return
  }
  const app = requireApp()
  const result = await resolveComment(app.client, await tokenFor(app, identity), target, commentId, solved)
  printOk({ identity, ...target, ...result })
}

async function listReply(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "page-size", "page-token", "as"], ["all"])
  noPositionals(invocation, "docs comments replies list")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  const identity = identityOf(invocation)
  const app = requireApp()
  const result = await listReplies(app.client, await tokenFor(app, identity), target, commentId, pageOptions(invocation))
  printOk({ identity, ...target, comment_id: commentId, ...result })
}

async function update(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "reply", "text", "content", "file", "as"], ["stdin", "dry-run"])
  noPositionals(invocation, "docs comments replies update")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  const replyId = requireId(strFlag(invocation.flags, "reply"), "--reply")
  const text = commentText(invocation)
  const identity = identityOf(invocation)
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity, ...target, comment_id: commentId, reply_id: replyId, text_length: text.length })
    return
  }
  const app = requireApp()
  const result = await updateReply(app.client, await tokenFor(app, identity), target, commentId, replyId, text)
  printOk({ identity, ...target, ...result })
}

async function remove(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["file-token", "file-type", "comment", "reply", "as"], ["dry-run"])
  noPositionals(invocation, "docs comments replies delete")
  const target = resolveTarget({ fileToken: strFlag(invocation.flags, "file-token"), fileType: strFlag(invocation.flags, "file-type") })
  const commentId = requireId(strFlag(invocation.flags, "comment"), "--comment")
  const replyId = requireId(strFlag(invocation.flags, "reply"), "--reply")
  const identity = identityOf(invocation)
  if (boolFlag(invocation.flags, "dry-run")) {
    printOk({ dry_run: true, identity, ...target, comment_id: commentId, reply_id: replyId })
    return
  }
  const app = requireApp()
  const result = await deleteReply(app.client, await tokenFor(app, identity), target, commentId, replyId)
  printOk({ identity, ...target, ...result })
}

function commentText(invocation: Invocation): string {
  const inline = strFlag(invocation.flags, "text")
  const fromBody = invocation.flags.content !== undefined || invocation.flags.file !== undefined || boolFlag(invocation.flags, "stdin")
  if (inline !== undefined && fromBody) throw new CliError("usage", "Use only one of --text, --content, --file, or --stdin")
  return requireText(inline ?? readBody(invocation.flags))
}

function pageOptions(invocation: Invocation): PageOptions {
  const rawSize = strFlag(invocation.flags, "page-size")
  const pageSize = rawSize === undefined ? undefined : Number(rawSize)
  if (pageSize !== undefined && !Number.isSafeInteger(pageSize)) throw new CliError("usage", "--page-size must be an integer")
  return { pageSize, pageToken: strFlag(invocation.flags, "page-token"), all: boolFlag(invocation.flags, "all") }
}

function noPositionals(invocation: Invocation, command: string): void {
  if (invocation.rest.length > 0) throw new CliError("usage", `${command} does not accept positional arguments`)
}

function validateFlags(invocation: Invocation, allowed: string[], switches: string[] = []): void {
  for (const [name, value] of Object.entries(invocation.flags)) {
    if (switches.includes(name)) {
      if (typeof value !== "boolean") throw new CliError("usage", `--${name} is a boolean option`)
      continue
    }
    if (!allowed.includes(name)) throw new CliError("usage", `Unsupported option: --${name}`)
    if (typeof value !== "string") throw new CliError("usage", `--${name} requires a value`)
  }
}

async function tokenFor(app: ReturnType<typeof requireApp>, identity: "user" | "bot"): Promise<string> {
  if (identity === "bot") return getBotToken(app.dir, app.client, app.config.appId, app.secret)
  return getUserToken(app.dir, app.client, app.config, app.secret)
}
