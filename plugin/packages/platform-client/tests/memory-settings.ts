import type { Context } from '@deepseek-ai/cordis'

export class MemorySettings {
  readonly document: Record<string, unknown> = {}

  configure(): () => void {
    return () => undefined
  }

  async update(namespace: string, patch: object): Promise<void> {
    const current = this.document[namespace]
    this.document[namespace] = {
      ...(current !== null && typeof current === 'object' ? current : {}),
      ...structuredClone(patch),
    }
  }

  describe(): never[] {
    return []
  }
}

export function provideSettings(context: Context, settings: MemorySettings): void {
  context.reflect.provide('settings', settings as never)
}

export function settingsDocument(settings: MemorySettings): Record<string, unknown> {
  return structuredClone(settings.document)
}
