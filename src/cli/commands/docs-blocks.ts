import { CliError } from "../../errors.ts"
import { getBotToken } from "../../auth/tenant.ts"
import { getUserToken } from "../../auth/user.ts"
import { printOk } from "../../output/envelope.ts"
import { deleteDocumentBlocks, listDocumentBlocks } from "../../domain/docs/blocks-delete.ts"
import { documentIdFromInput } from "../../domain/docs/service.ts"
import { identifier } from "../../domain/table-common.ts"
import { documentUrl } from "../../domain/docs/search.ts"
import { requireApp } from "../../runtime.ts"
import { boolFlag, strFlag } from "../args.ts"
import type { Flags, Invocation, Route } from "../route.ts"
import { identityOf } from "./api.ts"

const blockTypeNames: Record<string, number> = {
  page: 1, text: 2,
  heading1: 3, heading2: 4, heading3: 5, heading4: 6, heading5: 7, heading6: 8, heading7: 9, heading8: 10, heading9: 11,
  bullet: 12, ordered: 13, code: 14, quote: 15, todo: 17, bitable: 18, callout: 19, divider: 22,
  sheet: 30, table: 31, table_cell: 32, quote_container: 34, board: 43,
}

export function docBlockRoutes(): Route[] {
  return [
    { path: ["docs", "blocks", "list"], summary: "List document blocks with IDs, types and text previews; --document <ID-or-URL> [--type <csv>] [--revision <N>]", run: list },
    { path: ["docs", "blocks", "delete"], summary: "Delete explicit blocks by ID; --document <ID-or-URL> --block <id1,id2> [--revision <N>] [--allow-embedded] [--dry-run]", run: del },
  ]
}

export function parseBlockIds(raw: string): string[] {
  const ids = raw.split(",").map(item => item.trim()).filter(Boolean)
  if (!ids.length) throw new CliError("usage", "Missing --block")
  for (const id of ids) identifier(id, "block ID")
  return [...new Set(ids)]
}

export function parseBlockTypes(raw: string): number[] {
  const values = raw.split(",").map(item => item.trim().toLowerCase()).filter(Boolean)
  if (!values.length) throw new CliError("usage", "--type must contain at least one block type")
  const types = values.map(value => {
    if (Object.hasOwn(blockTypeNames, value)) return blockTypeNames[value]!
    if (/^\d+$/.test(value)) {
      const number = Number(value)
      if (Number.isSafeInteger(number) && number > 0) return number
    }
    throw new CliError("usage", `Unsupported block type: ${value}`, "Use a block_type number or a name such as text, heading1, bullet, ordered, quote, code, todo, divider, sheet, bitable, board.")
  })
  return [...new Set(types)]
}

async function list(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["document", "type", "revision", "as"])
  const document = strFlag(invocation.flags, "document")
  if (!document) throw new CliError("usage", "Missing --document")
  const documentId = identifier(documentIdFromInput(document), "document ID")
  const types = invocation.flags.type === undefined ? undefined : parseBlockTypes(String(invocation.flags.type))
  const revision = revisionOf(invocation.flags)
  const identity = identityOf(invocation)
  const app = requireApp()
  const result = await listDocumentBlocks(app.client, await tokenFor(app, identity), documentId, { revision, types })
  printOk({ identity, ...result, url: documentUrl(app.config.webBaseUrl, documentId) })
}

async function del(invocation: Invocation): Promise<void> {
  validateFlags(invocation, ["document", "block", "revision", "as"], ["dry-run", "allow-embedded"])
  const document = strFlag(invocation.flags, "document")
  const block = strFlag(invocation.flags, "block")
  if (!document || !block) {
    throw new CliError("usage", "Usage: kunlun-cli docs blocks delete --document <ID-or-URL> --block <id1,id2> [--revision <N>] [--allow-embedded] [--dry-run]")
  }
  const documentId = identifier(documentIdFromInput(document), "document ID")
  const blockIds = parseBlockIds(block)
  const revision = revisionOf(invocation.flags)
  const identity = identityOf(invocation)
  const app = requireApp()
  const result = await deleteDocumentBlocks(app.client, await tokenFor(app, identity), documentId, {
    blockIds, revision,
    allowEmbedded: boolFlag(invocation.flags, "allow-embedded"),
    dryRun: boolFlag(invocation.flags, "dry-run"),
  })
  printOk({ identity, ...result, url: documentUrl(app.config.webBaseUrl, documentId) })
}

function revisionOf(flags: Flags): number | undefined {
  const raw = strFlag(flags, "revision")
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) throw new CliError("usage", "--revision must be a nonnegative integer")
  return value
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
