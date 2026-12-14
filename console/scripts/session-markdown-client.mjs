import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const MARKDOWN_SOURCE_SHA256 = 'ad038923eaf42394344c4db02c24c63a9fd51ef22bdfd1c248993449d11a2698'
export const MARKDOWN_FACTORY = 'id:`@deepseek-ai/dsh-session-log-export`,factory:require=>{'

export function patchSessionMarkdownClient(bytes) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), MARKDOWN_SOURCE_SHA256, '会话导出客户端变化，必须重新核验 Markdown 复制接缝')
  const source = bytes.toString('utf8')
  const constructor = 'const copyController=new SessionMarkdownCopyController;'
  assert.equal(source.split(constructor).length, 2, 'Markdown 复制控制器接缝必须唯一')
  const fetcher = 'async(input,init)=>{const response=await globalThis.__DSH_TRANSPORT__.fetch(input,init??{});if(response.ok&&response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="text/markdown"){await response.body?.cancel();throw new Error("ENT_REMOTE_MARKDOWN_RESPONSE")}return response}'
  return Buffer.from(source.replace(constructor, `const copyController=new SessionMarkdownCopyController(${fetcher});`))
}
