/**
 * 115m 分层边界（本地 ESLint 插件）
 *
 * 规则只有一条：layer-boundary
 *   - 共享底座（player / shared / lib / platform）不得 import 任何页面驱动或入口。
 *
 * 为什么不用 no-restricted-imports：驱动层大量使用相对路径（`../modern/...`），
 * 字符串匹配不可靠；这里把 import 解析成绝对路径后再判层级。
 */
import path from 'node:path'

const SHARED = ['src/player/', 'src/shared/', 'src/lib/', 'src/platform/']
const DRIVERS = ['src/content/', 'src/entrypoints/']

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function inDir(file, dir) {
  const base = dir.endsWith('/') ? dir.slice(0, -1) : dir
  return file === base || file.endsWith(`/${base}`) || file.includes(`/${base}/`)
}

/** 把 import 说明符解析成绝对路径；第三方包返回 null（不判层级） */
function resolveSpec(spec, filename) {
  if (typeof spec !== 'string') return null
  if (spec.startsWith('.')) {
    return toPosix(path.resolve(path.dirname(filename), spec))
  }
  if (spec.startsWith('src/') || spec.startsWith('@/')) {
    const root = filename.slice(0, filename.indexOf('/src/'))
    const rest = spec.startsWith('@/') ? `src/${spec.slice(2)}` : spec
    return toPosix(path.resolve(root, rest))
  }
  return null
}

const rule = {
  meta: {
    type: 'problem',
    docs: { description: '分层边界：共享底座不得 import 页面驱动' },
    schema: [],
    messages: {
      sharedToDriver: '共享底座禁止导入页面驱动/入口。若确需能力，请改为参数/依赖注入。',
    },
  },
  create(context) {
    const filename = toPosix(context.filename || '')
    const isShared = SHARED.some(dir => inDir(filename, dir))

    if (!isShared) {
      return {}
    }

    function check(spec, node) {
      const target = resolveSpec(spec, filename)
      if (!target) return
      if (DRIVERS.some(dir => inDir(target, dir))) {
        context.report({ node, messageId: 'sharedToDriver' })
      }
    }

    return {
      ImportDeclaration(node) {
        check(node.source?.value, node.source)
      },
      ExportNamedDeclaration(node) {
        if (node.source) check(node.source.value, node.source)
      },
      ExportAllDeclaration(node) {
        check(node.source?.value, node.source)
      },
      ImportExpression(node) {
        check(node.source?.value, node.source)
      },
    }
  },
}

export default {
  meta: { name: '115m-boundary' },
  rules: { 'layer-boundary': rule },
}
