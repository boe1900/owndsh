import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = new URL('../', import.meta.url)
const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  cwd: fileURLToPath(root), encoding: 'utf8',
}).split('\0').filter(path => existsSync(new URL(path, root)) && /\.(?:java|[cm]?[jt]sx?)$/.test(path) && !/\/generated\/|\.gen\./.test(path))
const source = path => readFileSync(new URL(path, root), 'utf8')

// 只给已有长文件保留当前行数，新增文件统一适用 800 行上限。
const common = 'server/owndsh-common/owndsh-common-'
const legacy = new Map([
  ['console/src/routes/-index.test.tsx', 1432],
  ['console/src/features/models/model-editors.tsx', 1077],
  ['plugin/packages/platform-client/src/platform-service.ts', 984],
  ['plugin/packages/platform-client/tests/platform-service.spec.ts', 805],
  [common + 'mybatis/src/main/java/com/owndsh/common/mybatis/core/query/LambdaQueryBuilder.java', 1392],
  [common + 'mybatis/src/main/java/com/owndsh/common/mybatis/core/query/LambdaJoinQueryBuilder.java', 946],
  [common + 'mybatis/src/main/java/com/owndsh/common/mybatis/core/mapper/LambdaCrudChainWrapper.java', 909],
  [common + 'oss/src/main/java/com/owndsh/common/oss/client/AbstractOssClientImpl.java', 1252],
  [common + 'excel/src/main/java/com/owndsh/common/excel/utils/ExcelBuilder.java', 1110],
])

test('source file line budgets', () => {
  const violations = []
  for (const path of paths) {
    const count = source(path).replace(/\n$/, '').split('\n').length
    if (count > (legacy.get(path) ?? 800)) violations.push({ path, count })
  }
  assert.deepEqual(violations, [])
})

test('enterprise domain is independent of adapters and common stays below business modules', () => {
  for (const path of paths.filter(p => p.endsWith('.java') && p.includes('/src/main/java/'))) {
    if (path.startsWith('server/owndsh-common/')) {
      assert.doesNotMatch(source(path), /^import\s+(?:static\s+)?com\.owndsh\.(?:enterprise\.|system\.(?!api\.))/m, path)
    }
    if (path.includes('/enterprise/') && path.includes('/domain/')) {
      assert.doesNotMatch(source(path), /^import\s+(?:static\s+)?(?:org\.springframework\.|com\.owndsh\.enterprise\..*\.(?:web|application|persistence)\.)/m, path)
    }
  }
})

function violations(path, text) {
  const errors = []
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  function visit(node) {
    const fail = rule => errors.push(path + ':' + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1) + ' ' + rule)
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(file)
      if (callee === 'console.log') fail('使用模块日志接口')
      if (/^(?:(?:window|globalThis)\.)?fetch$/.test(callee)
        && /^(console\/src\/features\/|plugin\/packages\/ui\/src\/)/.test(path)
        && !['console/src/features/workspace/native-assembly.ts', 'plugin/packages/ui/src/local-api.ts'].includes(path)) {
        fail('通过 API client 或本地控制面发起请求')
      }
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const name = node.moduleSpecifier
      if (name && ts.isStringLiteral(name)) {
        if (/^axios(?:\/|$)/.test(name.text)) fail('复用现有 HTTP client')
        if (path.startsWith('plugin/packages/llm-gateway/') &&
          /^(?:openai|@anthropic-ai\/|@ai-sdk\/|ai$|@mariozechner\/pi-ai)/.test(name.text)) {
          fail('模型协议由 dsh-llm-pi-ai 提供')
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return errors
}

test('product requests, logging and model protocol use their designated entry points', () => {
  const product = paths.filter(p => /^(console\/src|plugin\/packages\/[^/]+\/src)\//.test(p)
    && !/\.(?:test|spec)\.|\/test\//.test(p))
  assert.ok(product.length > 0)
  assert.deepEqual(product.flatMap(p => violations(p, source(p))), [])
})

test('architecture checks distinguish network clients from business code and comments', () => {
  const path = 'console/src/features/example.ts'
  assert.equal(violations(path, "import axios from 'axios'; console.log(await fetch('/'))").length, 3)
  assert.deepEqual(violations(path, "// fetch('/')\nawait link.fetch('/')"), [])
  assert.equal(violations('plugin/packages/llm-gateway/src/new.ts', "import sdk from 'openai'").length, 1)
})
