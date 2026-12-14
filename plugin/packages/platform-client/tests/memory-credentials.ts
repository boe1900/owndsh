import type { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import type { CredentialKey, CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'

export class MemoryCredentials {
  record: CredentialRecord | undefined
  context?: Context

  async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const next = await mutate(structuredClone(this.record))
    if (next !== undefined) {
      this.record = structuredClone(next)
      this.context?.emit('credentials/record-updated', key)
    }
    return structuredClone(this.record)
  }

  async describeRecord() {
    return { configured: this.record !== undefined }
  }

  async deleteRecord(key: CredentialKey): Promise<void> {
    this.record = undefined
    this.context?.emit('credentials/record-updated', key)
  }
}

export function provideAuthorization(ctx: Context, credentials = new MemoryCredentials()): MemoryCredentials {
  credentials.context = ctx
  ctx.reflect.provide('credentials', credentials as unknown as CredentialProvider)
  new AuthorizationService(ctx)
  return credentials
}
