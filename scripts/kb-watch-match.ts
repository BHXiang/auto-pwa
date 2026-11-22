/**
 * kb-watch-match：用一段 reasoning 文本试 watcher 的规则命中。
 *
 * 用法：
 *   npx tsx scripts/kb-watch-match.ts --text "…约 10σ，这个结果不可靠…"
 *   npx tsx scripts/kb-watch-match.ts --file path/to/reasoning.txt
 *   printf '…' | npx tsx scripts/kb-watch-match.ts
 */
import { readFileSync } from 'node:fs'
import { matchWatchRules } from '../src/kb-watch.js'

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const fromFile = arg('file')
const text = arg('text') ?? (fromFile !== undefined ? readFileSync(fromFile, 'utf8') : readFileSync(0, 'utf8'))
const hit = matchWatchRules(text)
if (hit === undefined) {
  console.log('(无命中)')
} else {
  console.log(`card:    ${hit.cardId}`)
  console.log(`keyword: ${hit.keyword}`)
  console.log(`excerpt: ${hit.excerpt}`)
}
