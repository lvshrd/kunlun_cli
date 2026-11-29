import type { OpenApi } from "../../client/http.ts"
import { CliError } from "../../errors.ts"
import { str } from "../../json.ts"
import { dataOf, readPages } from "../table-common.ts"

const rootMetaPath = "/open-apis/drive/explorer/v2/root_folder/meta"
const filesPath = "/open-apis/drive/v1/files"
const createFolderPath = "/open-apis/drive/v1/files/create_folder"
const maxDepth = 16
const maxPageSize = 200

export interface FolderRef {
  name: string
  token: string
  path: string
}

export interface MissingFolder {
  name: string
  parent_path: string
  parent_token?: string
  depends_on?: number
}

export interface FolderPlan {
  root_token: string
  path: string
  existing: FolderRef[]
  to_create: MissingFolder[]
  folder_token?: string
}

export interface EnsureResult {
  folder_token: string
  path: string
  root_token: string
  reused: FolderRef[]
  created: FolderRef[]
}

export function normalizeFolderPath(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "")
  if (!trimmed) throw new CliError("usage", "--path must contain at least one folder name")
  const segments = trimmed.split(/[\\/]/).map(segment => segment.trim())
  if (segments.some(segment => segment.length === 0)) throw new CliError("usage", "--path contains an empty folder name")
  if (segments.some(segment => Buffer.byteLength(segment, "utf8") > 256)) {
    throw new CliError("usage", "Each folder name must be at most 256 bytes")
  }
  if (segments.length > maxDepth) throw new CliError("usage", `--path supports at most ${maxDepth} levels`)
  return segments
}

async function rootToken(api: OpenApi, accessToken: string): Promise<string> {
  const data = dataOf(await api.call({ method: "GET", path: rootMetaPath, token: accessToken }))
  const token = str(data.token)?.trim()
  if (!token) throw new CliError("api", "The root folder response is missing a token", "Verify that the current identity can access its own cloud space")
  return token
}

async function listFolderChildren(api: OpenApi, accessToken: string, folderToken: string): Promise<Record<string, unknown>[]> {
  const result = await readPages(async query => {
    const body = await api.call({
      method: "GET",
      path: filesPath,
      token: accessToken,
      query: { ...query, folder_token: folderToken },
    })
    const data = dataOf(body)
    return { data: { ...data, items: Array.isArray(data.files) ? data.files : [], page_token: data.next_page_token } }
  }, { all: true, pageSize: maxPageSize }, maxPageSize)
  return result.items as Record<string, unknown>[]
}

export async function resolveFolderPath(api: OpenApi, accessToken: string, rawPath: string): Promise<FolderPlan> {
  const segments = normalizeFolderPath(rawPath)
  const root = await rootToken(api, accessToken)
  const existing: FolderRef[] = []
  const toCreate: MissingFolder[] = []
  let currentToken = root
  let prefix = ""
  let missing = false

  for (const segment of segments) {
    const nextPrefix = prefix ? `${prefix}/${segment}` : segment
    if (missing) {
      toCreate.push({ name: segment, parent_path: prefix, depends_on: toCreate.length - 1 })
      prefix = nextPrefix
      continue
    }
    const children = await listFolderChildren(api, accessToken, currentToken)
    const matches = children.filter(child => child.type === "folder" && str(child.name)?.trim() === segment)
    if (matches.length > 1) {
      throw new CliError("ambiguous", `More than one folder is named ${segment}`, "Choose a different path or pass --folder-token with the exact folder token.", {
        path: nextPrefix,
        candidates: matches.map(child => ({ name: str(child.name), token: str(child.token), url: str(child.url) })),
      })
    }
    const match = matches[0]
    if (!match) {
      toCreate.push({ name: segment, parent_path: prefix, parent_token: currentToken })
      missing = true
      prefix = nextPrefix
      continue
    }
    const token = str(match.token)?.trim()
    if (!token) throw new CliError("api", "A matching folder response is missing its token", "Stop and inspect the folder; do not create a duplicate.")
    existing.push({ name: segment, token, path: nextPrefix })
    currentToken = token
    prefix = nextPrefix
  }

  return {
    root_token: root,
    path: segments.join("/"),
    existing,
    to_create: toCreate,
    ...(missing ? {} : { folder_token: currentToken }),
  }
}

export async function ensureFolderPath(api: OpenApi, accessToken: string, rawPath: string): Promise<EnsureResult> {
  const plan = await resolveFolderPath(api, accessToken, rawPath)
  const created: FolderRef[] = []
  if (plan.to_create.length === 0) {
    return {
      folder_token: plan.folder_token!,
      path: plan.path,
      root_token: plan.root_token,
      reused: plan.existing,
      created,
    }
  }

  let parentToken = plan.existing.at(-1)?.token ?? plan.root_token
  let parentPath = plan.existing.at(-1)?.path ?? ""
  for (const [index, item] of plan.to_create.entries()) {
    if (item.depends_on !== undefined) {
      const parent = created[item.depends_on]
      if (!parent) throw new CliError("api", "The folder creation plan is inconsistent", `Stop before creating ${item.name}; inspect the created folders.`)
      parentToken = parent.token
      parentPath = parent.path
    } else {
      parentToken = item.parent_token ?? plan.root_token
      parentPath = item.parent_path
    }
    const path = parentPath ? `${parentPath}/${item.name}` : item.name
    let data: Record<string, unknown>
    try {
      data = dataOf(await api.call({
        method: "POST",
        path: createFolderPath,
        token: accessToken,
        body: { name: item.name, folder_token: parentToken === plan.root_token ? "" : parentToken },
      }))
    } catch (err) {
      throw new CliError("write_unknown", `Folder creation failed at ${path}; its outcome may be unknown`, "Inspect the folders before retrying. No rollback or automatic retry was performed.", {
        path: plan.path,
        created_folders: created,
        failed_folder: { name: item.name, path, parent_path: parentPath },
        ...(err instanceof CliError ? { cause: { type: err.type, message: err.message } } : {}),
      })
    }
    const token = str(data.token)?.trim()
    if (!token) throw new CliError("write_unknown", `Folder ${path} may have been created, but the response has no token`, "Inspect the cloud space before retrying; do not create a duplicate.", {
      path: plan.path,
      created_folders: created,
      failed_folder: { name: item.name, path, parent_path: parentPath },
    })
    created.push({ name: item.name, token, path })
    parentToken = token
    parentPath = path
    if (index === plan.to_create.length - 1) {
      return { folder_token: token, path: plan.path, root_token: plan.root_token, reused: plan.existing, created }
    }
  }
  throw new CliError("api", "The folder creation plan did not produce a target folder", "Stop and inspect the cloud space before retrying.")
}
