/**
 * kb-digest-demo：打印"某个分析目录下，模型每轮实际会看到的注入文本"。
 *
 * 用法：
 *   PWA_KB=pointer npx tsx scripts/kb-digest-demo.ts --root <分析目录>
 *
 * 它走真实的 apply() 注册路径（假 ctx + 捕获 systemPrompt.context 的 text），
 * 所以看到的就是 harness 每轮会注入的那一段——用来核对"目录/指针有没有出现"。
 */
import { resolve } from 'node:path'
import { apply } from '../plugin/auto-pwa.js'

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const root = resolve(arg('root') ?? '.')
process.chdir(root)
process.env.PWA_KB = process.env.PWA_KB ?? 'pointer'

let render: (() => string) | undefined
const ctx = {
  tools: { register: () => {} },
  get: () => undefined,
  effect: (fn: () => void) => fn,
  systemPrompt: {
    context: (config: { text: () => string }) => {
      render = config.text
      return () => {}
    },
  },
}
apply(ctx as never)

if (render === undefined) {
  console.error('没有注册 systemPrompt.context：检查 profile 是否加载了 auto-pwa')
  process.exit(1)
}
console.log(`# root: ${root}`)
console.log(`# PWA_KB: ${process.env.PWA_KB}`)
console.log('--- injected ---')
console.log(render() === '' ? '(空)' : render())
