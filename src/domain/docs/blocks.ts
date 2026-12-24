import { inspectBlocks } from "./read.ts"

export { flattenNodes, parseInlineMarkdown, parseMarkdown, textBody } from "./markdown.ts"
export type { BlockNode, DocBlock, TextBody, TextElement, TextElementStyle } from "./markdown.ts"

import { flattenNodes, parseMarkdown } from "./markdown.ts"

export function contentToBlocks(content: string): ReturnType<typeof flattenNodes> {
  return flattenNodes(parseMarkdown(content))
}

export function blocksToMarkdown(blocks: unknown[]): string {
  return inspectBlocks(blocks).markdown
}

export function chunk<T>(items: T[], size: number): T[][] {
  if (size < 1) throw new Error("Batch size must be greater than 0")
  const batches: T[][] = []
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size))
  return batches
}
