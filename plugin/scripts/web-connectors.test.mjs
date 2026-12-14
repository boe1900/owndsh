import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'

const runtime = resolve(process.env.OWNDSH_TEST_RUNTIME ?? '../console/native-runtime')
const requireRuntime = createRequire(join(runtime, 'package.json'))
const manifest = requireRuntime('@deepseek-ai/dsh/package.json')
assert.equal(manifest.version, '0.3.0-rc.1')
const dshEntry = join(dirname(requireRuntime.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
const { chromium } = await import(process.env.OWNDSH_PLAYWRIGHT_MODULE ?? 'playwright')
const home = await mkdtemp(join(tmpdir(), 'owndsh-connectors-'))
const profile = join(home, 'profiles/web')
const market = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const pluginTitle = '团队文档连接器'
const bundle = join(profile, 'node_modules/owndsh-plugin')
await mkdir(bundle, { recursive: true })
for (const file of ['lib', 'package.json', 'cordis.patch.yml']) {
  await cp(new URL('../packages/bundle/' + file, import.meta.url), join(bundle, file), { recursive: true })
}
const pkg = JSON.parse(await readFile(join(bundle, 'package.json'), 'utf8'))
const modules = process.env.OWNDSH_TEST_MODULES ?? join(runtime, 'node_modules/.pnpm/node_modules')
await symlink(modules, join(bundle, 'node_modules'), 'dir')
await writeFile(join(profile, 'package.json'), JSON.stringify({
  name: 'owndsh-smoke', private: true, dependencies: { 'owndsh-plugin': pkg.version },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-client-ui-connectors', market, 'owndsh-plugin'] } },
}))
await mkdir(join(home, 'workspace'))
await mkdir(join(home, 'opener'))
const authorizeFile = join(home, 'authorize-url')
for (const name of ['open', 'xdg-open']) await writeFile(join(home, 'opener', name),
  '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.OWNDSH_AUTH_URL_FILE, process.argv.at(-1))\n', { mode: 0o700 })

const requestId = `req_${'0'.repeat(26)}`
const json = (res, value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
const bodyText = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString() }
const body = async req => JSON.parse(await bodyText(req))
const errors = [], methods = [], requests = [], codes = new Map()
let origin, installationId, refreshGrant
async function handle(req, res) {
  const url = new URL(req.url, origin)
  const pathname = url.pathname
  requests.push({ method: req.method, pathname })
  if (pathname === '/favicon.ico') return res.writeHead(204).end()
  if (pathname === '/enterprise/auth/v1/authorize') {
    const code = randomBytes(32).toString('base64url')
    codes.set(code, url.searchParams.get('code_challenge'))
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    const callback = new URL(url.searchParams.get('redirect_uri'))
    callback.searchParams.set('code', code); callback.searchParams.set('state', url.searchParams.get('state'))
    return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<a href="${callback.toString().replaceAll('&', '&amp;')}">确认登录</a>`)
  }
  if (pathname === '/enterprise/auth/v1/token') {
    const input = await body(req)
    if (input.grantType === 'authorization_code') {
      assert.equal(createHash('sha256').update(input.codeVerifier).digest('base64url'), codes.get(input.code))
      codes.delete(input.code); installationId = input.installationId
    } else assert.equal(input.refreshToken, refreshGrant)
    refreshGrant = `dshr_${randomBytes(32).toString('base64url')}`
    return json(res, { requestId, data: { accessToken: 'platform-access-e2e', tokenType: 'Bearer', expiresIn: 43200,
      refreshToken: refreshGrant, refreshExpiresIn: 2592000, clientId: 'dsh-desktop' } })
  }
  if (pathname === '/docs') {
    assert.equal(req.headers.authorization, undefined)
    if (req.method !== 'POST') return res.writeHead(405).end()
    const { id, method, params } = await body(req)
    methods.push(method)
    if (id === undefined) return res.writeHead(202).end()
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, serverInfo: { name: 'docs', version: '1' }, capabilities: { tools: {} } }
      : { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] }
    return json(res, { jsonrpc: '2.0', id, result })
  }
  if (req.method === 'GET' && pathname === '/authorized') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Authorized</title><p>Authorization complete.</p>')
    return
  }
  assert.equal(req.headers.authorization, 'Bearer platform-access-e2e')
  if (pathname.endsWith('/devices/enroll')) {
    const input = await body(req); assert.equal(input.harnessVersion, manifest.version)
    return json(res, { requestId, data: { id: '90018', userId: '10031', username: 'e2e', displayName: 'E2E', installationId,
      name: input.name, platform: input.platform, harnessVersion: input.harnessVersion, enterpriseBundleVersion: input.enterpriseBundleVersion,
      desiredRevision: 1, pluginInventoryDigest: null, pendingSessionEvents: 0, lastSuccessfulSyncAt: null,
      status: 'ACTIVE', lastSeenAt: '2026-09-22T00:00:00Z', revokedAt: null, revision: 1 } })
  }
  if (pathname.endsWith('/bootstrap')) return json(res, { requestId, data: { revision: 1,
    user: { id: '10031', username: 'e2e', displayName: 'E2E', departmentId: null }, device: { id: '90018', installationId, status: 'ACTIVE' },
    models: [{ alias: 'mcp-e2e', name: 'MCP E2E', apiProtocol: 'openai-completions', isDefault: true, contextWindow: 65536, maxTokens: 4096 }],
    quotas: [], plugins: { revision: 1, assignments: [] }, skills: { revision: 1, skills: [] },
    sessionPolicy: { enabled: false, retentionDays: 90, maxBatchBytes: 1048576 } } })
  if (pathname.endsWith('/logout')) return json(res, { requestId, data: { loggedOut: true } })
  if (pathname === '/enterprise/plugin-market/index.json') return json(res, {
    format: 1, title: { en: 'OwnDsh Plugin Market', zh: 'OwnDsh 插件市场' },
    metadata: { categories: {}, labels: {}, sortKeys: {} },
    plugins: [{
      name: '@example/team-docs', title: { en: 'Team Docs', zh: pluginTitle },
      metadata: { keywords: [], labels: [], sortKeys: {} },
      versions: [{ version: '1.0.0', publishTimestamp: 1792195200, source: { type: 'npm' }, engines: {} }],
    }],
  })
  if (pathname.endsWith('/chat/completions')) {
    const input = await body(req)
    assert.equal(req.headers['x-harness-version'], manifest.version)
    assert.equal(req.headers['x-enterprise-bundle-version'], pkg.version)
    assert.ok(input.messages.length > 0)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const choice of [
      { index: 0, delta: { role: 'assistant', content: 'Enterprise adapter online' }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: 'stop' },
    ]) res.write(`data: ${JSON.stringify({ id: 'chat-1', object: 'chat.completion.chunk', created: 1, model: 'mcp-e2e', choices: [choice] })}\n\n`)
    return res.end('data: [DONE]\n\n')
  }
  throw new Error(`Unexpected platform path ${pathname}`)
}
const server = createServer((req, res) => { void handle(req, res).catch(error => { errors.push(error.stack); json(res, { error: 'fixture failure' }, 500) }) })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`
await writeFile(join(profile, 'cordis.patch.yml'), `- id: owndsh\n  config:\n    baseUrl: '${origin}'\n`)
const env = { ...process.env, DSH_HOME: home, OWNDSH_AUTH_URL_FILE: authorizeFile,
  SSH_TTY: 'web-connectors-e2e', PATH: `${join(home, 'opener')}:${dirname(process.execPath)}:${process.env.PATH}` }
let harness, browser, page, output = ''
async function boot() {
  harness = spawn(process.execPath, [dshEntry, '--profile', 'web', '--port', '0', '--no-open'], { cwd: join(home, 'workspace'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  return await new Promise((resolve, reject) => {
    let startup = ''
    const timeout = setTimeout(() => reject(new Error('Web startup timeout')), 45000)
    const inspect = chunk => {
      startup += chunk; output += String(chunk).replace(/([?&]token=)[\w-]+/g, '$1[redacted]')
      const match = startup.match(/dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)
      if (match) { clearTimeout(timeout); resolve(match[1]) }
    }
    harness.stdout.on('data', inspect); harness.stderr.on('data', inspect)
    harness.once('exit', code => { clearTimeout(timeout); reject(new Error(`Harness exit ${code}`)) }); harness.once('error', reject)
  })
}
async function stop() { if (harness?.exitCode === null) { const done = once(harness, 'exit'); harness.kill('SIGINT'); await done } }
async function authorize(button) {
  await writeFile(authorizeFile, '')
  await button.click()
  let url
  for (let i = 0; i < 200; i++) { url = await readFile(authorizeFile, 'utf8').catch(() => ''); if (url) break; await delay(50) }
  assert.ok(url, 'Expected system browser handoff')
  const login = await browser.newPage()
  try { await login.goto(url); await login.getByRole('link', { name: '确认登录' }).click() } finally { await login.close() }
}
async function openTab() {
  await page.getByRole('button', { name: '插件', exact: true }).click()
  const listing = page.waitForResponse(response => new URL(response.url()).pathname === '/api/pluginMarket/search')
  await page.getByText('发现', { exact: true }).first().click()
  const { result } = await (await listing).json()
  assert.equal(result.ok, true, result.error?.message)
  assert.ok(requests.some(r => r.pathname === '/enterprise/plugin-market/index.json'))
  const teamPlugin = page.getByText(pluginTitle, { exact: true }).first()
  await teamPlugin.waitFor()
  await page.getByText('连接器', { exact: true }).first().click()
  for (const name of ['Linear', 'Notion', '飞书', '企业微信', '钉钉', '腾讯会议', '腾讯文档']) await page.getByText(name, { exact: true }).first().waitFor()
  await page.getByRole('button', { name: '添加 MCP 服务器', exact: true }).waitFor()
  await teamPlugin.waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('button', { name: '企业连接器', exact: true }).count(), 0)
}
try {
  const url = await boot()
  browser = await chromium.launch({ headless: true, ...(process.env.OWNDSH_CHROMIUM_PATH ? { executablePath: process.env.OWNDSH_CHROMIUM_PATH } : {}) })
  page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/enterprise/api/v1/local/connectors') errors.push('Unexpected enterprise connector request')
  })
  await page.goto(url)
  const gate = page.getByRole('dialog', { name: 'OwnDsh', exact: true })
  await authorize(gate.getByRole('button', { name: '登录企业账号', exact: true }))
  await gate.waitFor({ state: 'hidden' })
  const account = page.getByRole('button', { name: '账号菜单：E2E', exact: true })
  await account.click()
  await page.getByText('远程工作区', { exact: true }).waitFor()
  assert.equal(await page.getByText('联系我们', { exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  const editor = page.locator('[contenteditable="true"], [contenteditable="plaintext-only"], textarea').first()
  await editor.fill('Verify the model gateway')
  await editor.press('Enter')
  await page.getByText('Enterprise adapter online', { exact: true }).first().waitFor()
  await openTab()
  await page.getByRole('button', { name: '添加 MCP 服务器', exact: true }).click()
  const form = page.locator('[data-custom-server-page]')
  await form.getByLabel('名称', { exact: true }).fill('docs')
  await form.getByPlaceholder('https://').fill(origin + '/docs')
  assert.deepEqual(methods, [])
  await form.getByRole('button', { name: '保存', exact: true }).click()
  const docs = page.getByRole('button', { name: 'docs 的设置', exact: true })
  await docs.waitFor()
  for (let i = 0; i < 150 && !methods.includes('tools/list'); i++) await delay(100)
  assert.ok(methods.includes('tools/list'))
  await stop()
  await page.goto(await boot())
  await openTab()
  await docs.waitFor()
  await account.click()
  await page.getByText('退出登录', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '退出 OwnDsh 账号' }).getByRole('button', { name: '退出登录' }).click()
  await gate.waitFor()
  assert.ok(requests.some(row => row.pathname.endsWith('/logout')))
  await stop()
  const manifestPath = join(profile, 'package.json')
  const config = JSON.parse(await readFile(manifestPath, 'utf8'))
  config.dsh.profile.bundles = config.dsh.profile.bundles.filter(name => name !== market)
  await writeFile(manifestPath, JSON.stringify(config))
  await page.goto(await boot())
  await authorize(gate.getByRole('button', { name: '登录企业账号', exact: true }))
  await gate.waitFor({ state: 'hidden' })
  await account.waitFor()
  await page.getByRole('button', { name: '插件', exact: true }).click()
  await page.getByText('连接器', { exact: true }).first().waitFor()
  assert.equal(await page.getByText('发现', { exact: true }).count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS login, managed model, private market index, official catalog without enterprise directory, native MCP add, tools/list, restart, logout, login without market')
} catch (error) {
  console.error(output.slice(-2500), errors, requests, methods)
  if (page) console.error((await page.locator('body').innerText()).slice(-1100))
  throw error
} finally {
  await browser?.close()
  await stop()
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true })
}
