/**
 * [INPUT]: 依赖 deploy Compose/Nginx/脚本、单一 application.yml、Docker Compose v2 与测试环境变量。
 * [OUTPUT]: 验证内部数据服务加 HTTP Console/Server 拓扑、原生平台静态构建与目标平台运行镜像、发行 Harness 版本交叉校验、无外部 SQL 挂载与应用日志卷、GHCR/ACR 双仓库镜像和 GitHub 插件制品发布、默认免签名密钥与可选 key 归档、环境参数（含模型请求体上限）、幂等 bootstrap、API/SPA 路由与运维边界。
 * [POS]: T21/P2-08 部署与本地人工验收静态门禁，先于昂贵镜像构建发现配置漂移。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const TEST_ROOT = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(TEST_ROOT, '../..')
const DEPLOY_ROOT = resolve(TEST_ROOT, '..')
const COMPOSE = join(PROJECT_ROOT, 'docker-compose.yml')

function read(relative) {
  return readFileSync(join(PROJECT_ROOT, relative), 'utf8')
}

function composeConfig(baseImageRegistry = undefined) {
  const args = ['compose', '-f', COMPOSE, 'config', '--format', 'json']
  const env = {
    ...process.env,
    OWNDSH_SERVER_IMAGE: 'owndsh/server:test',
    OWNDSH_CONSOLE_IMAGE: 'owndsh/console:test',
    ...(baseImageRegistry ? { OWNDSH_BASE_IMAGE_REGISTRY: baseImageRegistry } : {}),
    ENT_PUBLIC_BASE_URL: 'https://platform.example.test',
    ENT_MODEL_REQUEST_MAX_BYTES: '16777216',
    ENT_POSTGRES_PASSWORD: 'postgres-fixture',
    ENT_REDIS_PASSWORD: 'redis-fixture',
    SA_TOKEN_JWT_SECRET_KEY: 'jwt-fixture',
    ENT_MASTER_KEY: '0123456789abcdef0123456789abcdef',
    ENT_BOOTSTRAP_ADMIN_USERNAME: 'platform.admin',
    ENT_BOOTSTRAP_ADMIN_PASSWORD: 'FixturePassword1!',
  }
  return JSON.parse(execFileSync('docker', args, { env, encoding: 'utf8' }))
}

test('compose publishes only the HTTP Console and pins all third-party images', () => {
  const config = composeConfig()
  assert.deepEqual(Object.keys(config.services).sort(), ['console', 'postgres', 'redis', 'server'])
  assert.equal(config.services.postgres.ports, undefined)
  assert.equal(config.services.redis.ports, undefined)
  assert.equal(config.services.server.ports, undefined)
  assert.equal(config.services.console.ports.length, 1)
  assert.equal(config.services.console.ports[0].target, 8080)
  assert.equal(config.services.server.image, 'owndsh/server:test')
  assert.equal(config.services.console.image, 'owndsh/console:test')
  assert.equal(config.services.console.secrets, undefined)
  assert.equal(config.services.server.secrets, undefined)
  assert.equal(config.services.postgres.configs, undefined)
  assert.equal(config.configs, undefined)
  assert.deepEqual(config.services.postgres.volumes.map(({ source, target }) => ({ source, target })), [
    { source: 'postgres_data', target: '/var/lib/postgresql/data' },
  ])
  assert.match(config.services.postgres.image, /postgres:17\.6-alpine3\.22@sha256:[a-f0-9]{64}$/)
  assert.match(config.services.redis.image, /redis:7\.4\.5-alpine3\.21@sha256:[a-f0-9]{64}$/)
  assert.equal(config.services.server.platform, undefined)
  assert.equal(config.services.console.platform, undefined)
  assert.equal(config.services.server.environment.ENT_ALLOW_INSECURE_OIDC, 'false')
  assert.equal(config.services.server.environment.ENT_MODEL_REQUEST_MAX_BYTES, '16777216')
  assert.equal(config.services.server.environment.XDG_CACHE_HOME, '/tmp')
  assert.equal(config.services.server.read_only, true)
  assert.deepEqual(config.services.server.networks.backend.aliases, ['owndsh-server'])
  assert.deepEqual(Object.keys(config.volumes).sort(), ['postgres_data', 'redis_data'])
  assert.ok(config.services.server.tmpfs.some(mount =>
    typeof mount === 'string' ? mount.split(':')[0] === '/tmp' : mount.target === '/tmp'
  ))
})

test('root Compose has Aliyun ACR images and overridable test defaults', () => {
  const entry = read('docker-compose.yml')
  const compose = read('deploy/compose/compose.yml')
  const environment = read('.env.example')
  assert.match(entry, /include:\n\s+- path: \.\/deploy\/compose\/compose\.yml/)
  assert.match(entry, /env_file: \.\/\.env\.example/)
  assert.match(compose, /registry\.cn-hangzhou\.aliyuncs\.com\/cola1900\/owndsh-server:next/)
  assert.match(compose, /registry\.cn-hangzhou\.aliyuncs\.com\/cola1900\/owndsh-console:next/)
  for (const variable of [
    'ENT_POSTGRES_PASSWORD', 'ENT_REDIS_PASSWORD', 'SA_TOKEN_JWT_SECRET_KEY',
    'ENT_BOOTSTRAP_ADMIN_PASSWORD',
  ]) assert.match(compose, new RegExp(`\\$\\{${variable}:-`))
  assert.doesNotMatch(compose, /ENT_ADMIN_REDIRECT_URI/)
  assert.doesNotMatch(environment, /ENT_ADMIN_REDIRECT_URI/)
  assert.doesNotMatch(environment, /OWNDSH_POSTGRES_BASELINE/)
  assert.doesNotMatch(compose, /OWNDSH_POSTGRES_BASELINE|docker-entrypoint-initdb\.d/)
  assert.doesNotMatch(environment, /OWNDSH_STATE_DIR/)
  assert.match(environment, /^ENT_BOOTSTRAP_ADMIN_USERNAME=admin$/m)
  assert.match(environment, /^ENT_BOOTSTRAP_ADMIN_PASSWORD=owndsh$/m)
  assert.match(environment, /^ENT_POSTGRES_PASSWORD=owndsh$/m)
  assert.match(environment, /^ENT_REDIS_PASSWORD=owndsh$/m)
  assert.match(environment, /^SA_TOKEN_JWT_SECRET_KEY=.+$/m)
  assert.match(environment, /^ENT_MASTER_KEY=.{32}$/m)
  assert.match(read('.gitignore'), /^\.owndsh\/$/m)
  assert.match(read('.dockerignore'), /^\.owndsh$/m)
})

test('root Compose starts without .env and derives public URLs from the published port', () => {
  const env = { ...process.env, OWNDSH_HTTP_PORT: '19090' }
  delete env.ENT_PUBLIC_BASE_URL
  delete env.ENT_MODEL_REQUEST_MAX_BYTES
  delete env.OWNDSH_SERVER_IMAGE
  delete env.OWNDSH_CONSOLE_IMAGE
  delete env.OWNDSH_BASE_IMAGE_REGISTRY
  const config = JSON.parse(execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '-f', COMPOSE, 'config', '--format', 'json',
  ], { env, encoding: 'utf8' }))
  assert.equal(config.services.server.image, 'registry.cn-hangzhou.aliyuncs.com/cola1900/owndsh-server:next')
  assert.equal(config.services.console.image, 'registry.cn-hangzhou.aliyuncs.com/cola1900/owndsh-console:next')
  assert.ok(config.services.postgres.image.startsWith('docker.io/library/postgres:'))
  assert.ok(config.services.redis.image.startsWith('docker.io/library/redis:'))
  assert.equal(config.services.server.environment.ENT_PUBLIC_BASE_URL, 'http://localhost:19090')
  assert.equal(config.services.server.environment.ENT_MODEL_REQUEST_MAX_BYTES, '33554432')
  assert.equal(config.services.server.environment.ENT_ADMIN_REDIRECT_URI, undefined)
  assert.equal(config.services.server.environment.ENT_BOOTSTRAP_ADMIN_USERNAME, 'admin')
  assert.equal(config.services.server.environment.ENT_BOOTSTRAP_ADMIN_PASSWORD, 'owndsh')
})

test('release workflow builds once for GHCR and ACR and selects npm tags with OIDC', () => {
  const workflow = read('.github/workflows/release.yml')
  assert.match(workflow, /registry: ghcr\.io/)
  assert.match(workflow, /packages: write/)
  assert.ok(workflow.includes('password: ${{ secrets.GITHUB_TOKEN }}'))
  assert.ok(workflow.includes('ghcr.io/${{ github.repository_owner }}/owndsh-${{ matrix.name }}'))
  assert.match(workflow, /registry: registry\.cn-hangzhou\.aliyuncs\.com/)
  assert.ok(workflow.includes('registry.cn-hangzhou.aliyuncs.com/cola1900/owndsh-${{ matrix.name }}'))
  assert.ok(workflow.includes('username: ${{ secrets.ALIYUN_REGISTRY_USERNAME }}'))
  assert.ok(workflow.includes('password: ${{ secrets.ALIYUN_REGISTRY_PASSWORD }}'))
  assert.match(workflow, /outputs: type=image,oci-artifact=false/)
  assert.doesNotMatch(workflow, /provenance: false/)
  assert.equal(workflow.match(/uses: docker\/build-push-action@/g).length, 1)
  assert.match(workflow, /tags: \['v\*'\]/)
  assert.match(workflow, /tag=latest/);
  assert.match(workflow, /then tag=next; fi/);
  assert.match(workflow, /type=raw,value=next/)
  assert.match(workflow, /flavor: latest=false/)
  assert.match(workflow, /id-token: write/)
  assert.match(workflow, /uses: actions\/upload-artifact@v4/)
  assert.match(workflow, /uses: actions\/download-artifact@v4/)
  assert.match(workflow, /npm publish \.\/plugin-package\/\*\.tgz --tag "\$tag" --provenance --access public/)
  assert.doesNotMatch(workflow, /NPM_TOKEN|NODE_AUTH_TOKEN|type=raw,value=latest/)
})

test('compose registry mirror cannot change pinned runtime image content', () => {
  const config = composeConfig('mirror.gcr.io/library')
  assert.match(config.services.postgres.image, /^mirror\.gcr\.io\/library\/postgres:17\.6-alpine3\.22@sha256:[a-f0-9]{64}$/)
  assert.match(config.services.redis.image, /^mirror\.gcr\.io\/library\/redis:7\.4\.5-alpine3\.21@sha256:[a-f0-9]{64}$/)
})

test('bootstrap credentials and runtime secrets come directly from overridable environment values', () => {
  const config = composeConfig()
  assert.equal(config.secrets, undefined)
  assert.equal(config.services.postgres.environment.POSTGRES_PASSWORD, 'postgres-fixture')
  assert.equal(config.services.redis.environment.REDIS_PASSWORD, 'redis-fixture')
  assert.deepEqual(
    Object.fromEntries([
      'ENT_BOOTSTRAP_ADMIN_USERNAME', 'ENT_BOOTSTRAP_ADMIN_PASSWORD', 'ENT_POSTGRES_PASSWORD',
      'ENT_REDIS_PASSWORD', 'SA_TOKEN_JWT_SECRET_KEY', 'ENT_MASTER_KEY',
    ].map(name => [name, config.services.server.environment[name]])),
    {
      ENT_BOOTSTRAP_ADMIN_USERNAME: 'platform.admin',
      ENT_BOOTSTRAP_ADMIN_PASSWORD: 'FixturePassword1!',
      ENT_POSTGRES_PASSWORD: 'postgres-fixture',
      ENT_REDIS_PASSWORD: 'redis-fixture',
      SA_TOKEN_JWT_SECRET_KEY: 'jwt-fixture',
      ENT_MASTER_KEY: '0123456789abcdef0123456789abcdef',
    }
  )
})

test('HTTP gateway preserves an upstream HTTP(S) origin and keeps model SSE unbuffered', () => {
  const nginx = read('deploy/nginx/nginx.conf')
  assert.match(nginx, /proxy_set_header Forwarded "";/)
  assert.match(nginx, /proxy_set_header X-Forwarded-For \$remote_addr;/)
  assert.match(nginx, /proxy_set_header Host \$http_host;/)
  assert.match(nginx, /proxy_set_header X-Forwarded-Host \$http_host;/)
  assert.match(nginx, /listen 8080;/)
  assert.match(nginx, /map \$http_x_forwarded_proto \$external_proto \{[\s\S]*?https https;[\s\S]*?default \$scheme;/)
  assert.match(nginx, /proxy_set_header X-Forwarded-Proto \$external_proto;/)
  assert.match(nginx, /proxy_set_header X-Forwarded-Port \$http_x_forwarded_port;/)
  assert.doesNotMatch(nginx, /proxy_set_header (?:Host|X-Forwarded-Host) \$host;/)
  assert.doesNotMatch(nginx, /\$server_port/)
  assert.doesNotMatch(nginx, /\$proxy_add_x_forwarded_for/)
  assert.doesNotMatch(nginx, /\/prod-api/)
  assert.match(nginx, /upstream enterprise_server \{[\s\S]*?server owndsh-server:8080;/)
  assert.match(nginx, /location ~ \^\/enterprise\/gateway\/v1\/\(\?:chat\/completions\|responses\|messages\)\$/)
  assert.match(nginx, /enterprise\/gateway\/v1\/[\s\S]*?proxy_buffering off;/)
  assert.match(nginx, /location = \/enterprise\/plugin-market\/index\.json \{[\s\S]*?proxy_pass http:\/\/enterprise_server;/)
  assert.doesNotMatch(nginx, /ssl_certificate|ssl_protocols|Strict-Transport-Security/)
  assert.match(nginx, /add_header Referrer-Policy strict-origin always;/)
  assert.doesNotMatch(nginx, /add_header Referrer-Policy no-referrer/)
  const adminCallback = nginx.indexOf('location = /enterprise/auth/callback {')
  assert.ok(adminCallback >= 0)
  assert.match(
    nginx.slice(adminCallback),
    /root \/usr\/share\/nginx\/html;[\s\S]*?try_files \/index\.html =404;/
  )
  for (const namespace of ['admin/v1/', 'api/v1/', 'auth/']) {
    assert.match(
      nginx,
      new RegExp(`location /enterprise/${namespace.replaceAll('/', '\\/')} \\{[\\s\\S]*?proxy_pass http://enterprise_server;`)
    )
  }
  assert.doesNotMatch(nginx, /location \/enterprise\/ \{[\s\S]*?proxy_pass http:\/\/enterprise_server;/)
  for (const [directive, directory] of [
    ['client_body_temp_path', 'client_temp'],
    ['proxy_temp_path', 'proxy_temp'],
    ['fastcgi_temp_path', 'fastcgi_temp'],
    ['uwsgi_temp_path', 'uwsgi_temp'],
    ['scgi_temp_path', 'scgi_temp'],
  ]) {
    assert.match(nginx, new RegExp(`${directive} /tmp/${directory};`))
  }
  const console = composeConfig().services.console
  assert.equal(console.read_only, true)
  assert.ok(console.tmpfs.some(mount =>
    typeof mount === 'string' ? mount.split(':')[0] === '/tmp' : mount.target === '/tmp'
  ))
})

test('server has one environment-driven application configuration', () => {
  const resources = join(PROJECT_ROOT, 'server/owndsh-server/src/main/resources')
  const applications = readdirSync(resources).filter(file => /^application.*\.ya?ml$/.test(file))
  const application = read('server/owndsh-server/src/main/resources/application.yml')
  assert.deepEqual(applications, ['application.yml'])
  for (const variable of [
    'ENT_POSTGRES_HOST', 'ENT_POSTGRES_PASSWORD', 'ENT_REDIS_HOST', 'ENT_REDIS_PASSWORD',
    'ENT_BOOTSTRAP_ADMIN_USERNAME', 'ENT_BOOTSTRAP_ADMIN_PASSWORD',
  ]) assert.match(application, new RegExp(`\\$\\{${variable}`))
  assert.doesNotMatch(application, /ENT_ADMIN_REDIRECT_URI|admin-redirect-uri/)
  assert.match(application, /include: \$\{MANAGEMENT_ENDPOINTS_WEB_EXPOSURE_INCLUDE:health\}/)
  assert.match(application, /show-details: \$\{MANAGEMENT_ENDPOINT_HEALTH_SHOW_DETAILS:never\}/)
  assert.match(application, /api-docs:\n\s+#.*\n\s+enabled: \$\{SPRINGDOC_API_DOCS_ENABLED:false\}/)
  assert.doesNotMatch(application, /configtree:|@profiles\.active@|@logging\.level@/)
})

test('operations scripts parse, keep Harness bundles aligned, and rollback cannot remove or restore data', () => {
  const scriptDirectory = join(DEPLOY_ROOT, 'scripts')
  const scripts = readdirSync(scriptDirectory).filter(file => file.endsWith('.sh'))
  for (const script of scripts) execFileSync('sh', ['-n', join(scriptDirectory, script)])
  const rollback = read('deploy/scripts/rollback.sh')
  const executableRollback = rollback.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  assert.doesNotMatch(executableRollback, /down\s+(?:[^\n]*\s)?-v/)
  assert.doesNotMatch(executableRollback, /pg_restore|redis\.rdb|enterprise-keys\.tar/)
  assert.match(rollback, /key_fingerprint/)
  assert.match(rollback, /old_release=\$\(env_value OWNDSH_ROLLBACK_FROM_RELEASE/)
  assert.match(rollback, /replace_env OWNDSH_RELEASE_VERSION "\$old_release"/)
  assert.match(rollback, /releases\/\$old_release\/harness\/\$old_harness_bundle/)
  assert.doesNotMatch(rollback, /cordis\.patch\.yml/)
  const upgrade = read('deploy/scripts/upgrade.sh')
  assert.match(upgrade, /release_root\/harness\/\$new_harness_bundle/)
  assert.doesNotMatch(upgrade, /cordis\.patch\.yml/)
  const backup = read('deploy/scripts/backup.sh')
  assert.match(backup, /data-output/)
  assert.match(backup, /key-output/)
  assert.match(backup, /普通数据与 key 备份目录必须分离/)
  const restore = read('deploy/scripts/restore.sh')
  assert.match(restore, /redis-check-rdb \/restore\/redis\.rdb/)
  assert.match(restore, /--appendonly no/)
  assert.match(restore, /CONFIG SET appendonly yes/)
  assert.match(restore, /appendonly\.aof\.manifest/)
  const release = read('deploy/scripts/build-release.sh')
  assert.match(release, /bundle_name=\$\(node -p/)
  assert.doesNotMatch(release, /postgres_owndsh\.sql|package_root\/database/)
  assert.match(release, /OWNDSH_USE_LOCAL_BASE_IMAGES/)
  assert.match(release, /docker image ls --digests/)
  assert.match(release, /DOCKER_BUILDKIT=0 docker build/)
  assert.match(release, /harness_lock="\$source_root\/upstream\/deepseek-harness\.lock\.json"/)
  assert.match(release, /OWNDSH_HARNESS_VERSION=\$harness_version/)
  assert.match(release, /OWNDSH_HARNESS_SOURCE_FIXTURE_VERSION=\$harness_source_fixture_version/)
  assert.match(release, /OWNDSH_HARNESS_SOURCE_FIXTURE_COMMIT=\$harness_source_fixture_commit/)
  assert.doesNotMatch(release, /OWNDSH_HARNESS_COMMIT=/)
  assert.match(release, /console\/BEAUTIFUL_UI_LICENSE/)
  assert.doesNotMatch(release, /OWNDSH_HARNESS_VERSION=\d/)
  assert.doesNotMatch(release, /admin-web\/LICENSE/)
  assert.doesNotMatch(release, /plugin\/artifacts/)
  for (const script of scripts.filter(file => file !== 'common.sh')) {
    assert.doesNotMatch(read(`deploy/scripts/${script}`), /\bsha256sum\b/)
  }
})

test('release Harness metadata uses the exact bundle and Console runtime, rejecting a mismatched or ranged version', () => {
  const release = read('deploy/scripts/build-release.sh')
  const program = release.match(/harness_version=\$\(node -e '([\s\S]*?)' "\$source_root\/plugin\/packages\/bundle\/package.json"/)
  assert.ok(program)
  const state = mkdtempSync(join(tmpdir(), 'owndsh-release-version-'))
  try {
    const bundle = join(state, 'bundle.json')
    const native = join(state, 'native.json')
    const version = JSON.parse(read('console/native-runtime/package.json')).dependencies['@deepseek-ai/dsh']
    writeFileSync(bundle, read('plugin/packages/bundle/package.json'))
    writeFileSync(native, read('console/native-runtime/package.json'))
    const run = () => spawnSync(process.execPath, ['-e', program[1], bundle, native], { encoding: 'utf8' })
    const current = run()
    assert.equal(current.status, 0, current.stderr)
    assert.equal(current.stdout, version)
    writeFileSync(native, JSON.stringify({ dependencies: { '@deepseek-ai/dsh': '0.0.0' } }))
    assert.notEqual(run().status, 0)
    writeFileSync(native, JSON.stringify({ dependencies: { '@deepseek-ai/dsh': `^${version}` } }))
    writeFileSync(bundle, JSON.stringify({ peerDependencies: { '@deepseek-ai/dsh-llm': `^${version}` } }))
    assert.notEqual(run().status, 0)
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('portable SHA-256 helper emits and verifies standard manifests', () => {
  const state = mkdtempSync(join(tmpdir(), 'owndsh-sha256-'))
  const payload = join(state, 'payload.txt')
  const common = join(DEPLOY_ROOT, 'scripts', 'common.sh')
  writeFileSync(payload, 'portable-release-checksum\n')
  const expected = createHash('sha256').update(readFileSync(payload)).digest('hex')
  const output = execFileSync('sh', [
    '-c', '. "$1"; require_sha256; sha256sum_compat "$2"', 'sh', common, payload,
  ], { encoding: 'utf8' })
  assert.equal(output.trim().split(/\s+/)[0], expected)

  writeFileSync(join(state, 'SHA256SUMS'), `${expected}  payload.txt\n`)
  execFileSync('sh', [
    '-c', '. "$1"; sha256sum_compat -c SHA256SUMS >/dev/null', 'sh', common,
  ], { cwd: state })
})

test('offline operations back up only the platform master key', () => {
  const state = mkdtempSync(join(tmpdir(), 'owndsh-master-key-'))
  const secrets = join(state, 'secrets')
  const common = join(DEPLOY_ROOT, 'scripts', 'common.sh')
  mkdirSync(secrets)
  writeFileSync(join(secrets, 'enterprise_master_key'), 'fixture-master-key')
  const run = script => execFileSync('sh', ['-c', '. "$1"; ' + script, 'sh', common], {
    encoding: 'utf8', stdio: 'pipe', env: { ...process.env, OWNDSH_STATE_DIR: state },
  }).trim()
  try {
    assert.equal(run('backup_key_files'), 'enterprise_master_key')
    assert.match(run('key_fingerprint'), /^[a-f0-9]{64}$/)
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('installer rejects runtime.env injection and invalid published ports before mutation', () => {
  const install = join(DEPLOY_ROOT, 'scripts', 'install.sh')
  const sharedArgs = [
    '--state-dir', join(tmpdir(), 'owndsh-install-input'),
    '--bootstrap-admin', 'platform.admin',
    '--bootstrap-password-file', '/not-read',
  ]
  const injectedAuthority = 'https://platform.example.test\nOWNDSH_SERVER_IMAGE=attacker'
  const injected = spawnSync('sh', [
    install,
    '--public-base-url', injectedAuthority,
    ...sharedArgs,
  ], {
    encoding: 'utf8',
  })
  assert.notEqual(injected.status, 0)
  assert.match(injected.stderr, /public base URL不能包含换行/)

  const invalidPort = spawnSync('sh', [
    install,
    '--public-base-url', 'https://platform.example.test',
    ...sharedArgs,
    '--http-port', '65536',
  ], { encoding: 'utf8' })
  assert.notEqual(invalidPort.status, 0)
  assert.match(invalidPort.stderr, /1\.\.65535/)

  const unsupportedScheme = spawnSync('sh', [
    install,
    '--public-base-url', 'ftp://platform.example.test',
    ...sharedArgs,
  ], { encoding: 'utf8' })
  assert.notEqual(unsupportedScheme.status, 0)
  assert.match(unsupportedScheme.stderr, /HTTP\(S\) authority/)

  const httpAccepted = spawnSync('sh', [
    install,
    '--public-base-url', 'http://platform.example.test:8080',
    ...sharedArgs,
  ], { encoding: 'utf8' })
  assert.notEqual(httpAccepted.status, 0)
  assert.match(httpAccepted.stderr, /缺少文件: \/not-read/)
  assert.doesNotMatch(httpAccepted.stderr, /public base URL|HTTP 端口/)

  const invalidProject = spawnSync('sh', [
    install,
    '--public-base-url', 'https://platform.example.test',
    ...sharedArgs,
  ], { encoding: 'utf8', env: { ...process.env, OWNDSH_COMPOSE_PROJECT_NAME: 'unsafe project' } })
  assert.notEqual(invalidProject.status, 0)
  assert.match(invalidProject.stderr, /OWNDSH_COMPOSE_PROJECT_NAME 格式不安全/)
})

test('Docker build contexts lock every build and runtime base by digest', () => {
  for (const file of ['deploy/compose/Dockerfile.server', 'deploy/compose/Dockerfile.console']) {
    const dockerfile = read(file)
    assert.match(dockerfile, /ARG OWNDSH_BASE_IMAGE_REGISTRY=docker\.io\/library/)
    const imageArgs = dockerfile.split('\n').filter(line => /^ARG OWNDSH_(?:MAVEN|JRE|NODE|NGINX)_IMAGE=/.test(line))
    assert.equal(imageArgs.length, 2)
    for (const line of imageArgs) {
      assert.match(line, /=\$\{OWNDSH_BASE_IMAGE_REGISTRY\}\//)
      assert.match(line, /@sha256:[a-f0-9]{64}$/)
    }
    const from = dockerfile.split('\n').filter(line => line.startsWith('FROM '))
    assert.ok(from.length >= 2)
    for (const line of from) {
      assert.match(line, /^FROM (?:--platform=\$BUILDPLATFORM )?\$\{OWNDSH_(?:MAVEN|JRE|NODE|NGINX)_IMAGE\}(?:\s+AS\s+\w+)?$/)
    }
  }
  assert.match(
    read('deploy/compose/Dockerfile.server'),
    /eclipse-temurin:21\.0\.8_9-jre-jammy@sha256:[a-f0-9]{64}/
  )
  const console = read('deploy/compose/Dockerfile.console')
  const nodeImage = console.match(/^ARG OWNDSH_NODE_IMAGE=.*node:(\d+\.\d+\.\d+).*@(sha256:[a-f0-9]{64})$/m)
  assert.ok(nodeImage)
  const minimumNode = JSON.parse(read('console/package.json')).engines.node
  assert.match(minimumNode, /^>=\d+\.\d+\.\d+$/)
  assert.ok(nodeImage[1].localeCompare(minimumNode.slice(2), 'en', { numeric: true }) >= 0)
  assert.ok(read('deploy/scripts/build-release.sh').includes(`node_image=$(local_image_by_digest ${nodeImage[2]})`))
  assert.deepEqual(console.split('\n').filter(line => line.startsWith('FROM ')), [
    'FROM --platform=$BUILDPLATFORM ${OWNDSH_NODE_IMAGE} AS build',
    'FROM ${OWNDSH_NGINX_IMAGE}',
  ])
  assert.match(console, /WORKDIR \/workspace\/console/)
  assert.match(console, /pnpm@11\.24\.0/)
  assert.match(console, /COPY contracts\/ \/workspace\/contracts\//)
  assert.match(console, /COPY --from=build \/workspace\/console\/dist\//)
  assert.doesNotMatch(console, /admin-web/)
  assert.match(read('.dockerignore'), /deploy\/secrets/)
})

test('local demo starts one real Harness without candidate automation', () => {
  const localDemo = read('scripts/local-demo.sh')
  assert.match(localDemo, /plugin --profile web add --ignore-scripts/)
  assert.match(localDemo, /dsh --profile web --port "\$harness_port"/)
  assert.match(localDemo, /OWNDSH_LOCAL_HARNESS_ROOT=.*PATH="\$harness_bin:\$PATH"/)
  assert.match(localDemo, /exec corepack pnpm@11\.7\.0 --dir "\$OWNDSH_LOCAL_HARNESS_ROOT" dsh "\$@"/)
  assert.match(localDemo, /platform_origin="http:\/\/127\.0\.0\.1:\$http_port"/)
  assert.match(localDemo, /--http-port "\$http_port"/)
  assert.doesNotMatch(localDemo, /NODE_EXTRA_CA_CERTS|openssl|tls-cert|tls-key|https-port/)
  assert.match(localDemo, /COMPOSE_PROGRESS=quiet/)
  assert.doesNotMatch(localDemo, /playwright|candidate-harness|manual_acceptance|accept:t22/)
})
