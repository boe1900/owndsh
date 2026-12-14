import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import React from 'react'
import * as reactDom from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import { render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { patchRemoteImages } from './remote-images.mjs'

const runtime = createRequire(resolve('native-runtime/package.json'))
const official = createRequire(runtime.resolve('@deepseek-ai/dsh/package.json'))
const source = await readFile(official.resolve('@deepseek-ai/dsh-client-ui-primitives/client'), 'utf8')
const modules = new Map([
  ['react', React], ['react-dom', reactDom], ['react/jsx-runtime', jsxRuntime],
  ['@deepseek-ai/dsh-client-store', {}],
])
let primitives
const loader = { load({ chunk, factory }) {
  const value = factory(name => {
    if (!modules.has(name)) throw new Error('Unexpected client dependency: ' + name)
    return modules.get(name)
  })
  if (chunk) modules.set('./' + chunk, value)
  else primitives = value
} }
vi.stubGlobal('__ModuleLoader__', loader)
// ImagePreview 只在 Markdown 文件链接的悬停卡片内使用，没有单独导出。
let ImagePreview
const patched = patchRemoteImages(source).replace('function ImagePreview(', 'capture(ImagePreview);function ImagePreview(')
new Function('capture', patched)(component => { ImagePreview = component })
vi.unstubAllGlobals()
afterEach(() => { vi.unstubAllGlobals() })

const src = 'https://example.invalid/remote.png'
const alt = 'Sample'
const props = { src, alt, loadingLabel: 'Loading', failedLabel: 'Unavailable' }

test.each(['ImagePreview', 'MarkdownText'])('%s waits for the remote image and disposes its local URL', async component => {
  const media = Promise.withResolvers()
  const fetchImage = vi.fn(() => media.promise)
  vi.stubGlobal('__OWNDSH_NATIVE_IMAGE__', fetchImage)
  const element = component === 'MarkdownText'
    ? React.createElement(primitives.MarkdownText, { text: `![${alt}](${src})` })
    : React.createElement(ImagePreview, props)
  const view = render(element)
  expect(view.container.querySelector('img')).toBeNull()
  expect(fetchImage).toHaveBeenCalledWith(src, expect.any(AbortSignal))
  const dispose = vi.fn()
  media.resolve({ url: 'blob:local-image', dispose })
  expect((await view.findByAltText(alt)).getAttribute('src')).toBe('blob:local-image')
  view.unmount()
  expect(dispose).toHaveBeenCalledTimes(1)
})

test('a failed hover preview shows the native error label without requesting the original URL', async () => {
  vi.stubGlobal('__OWNDSH_NATIVE_IMAGE__', vi.fn().mockRejectedValue(new Error('unavailable')))
  const view = render(React.createElement(ImagePreview, props))
  await view.findByText('Unavailable')
  expect(view.container.querySelector('img')).toBeNull()
})
