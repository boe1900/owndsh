/** 由宿主进程提供给 Cordis 的能力。不可从用户配置或网络请求中读取。 */
export interface OwnDshHost {
  readonly openBrowser: (url: string, signal: AbortSignal) => Promise<void>
  /** 注册后才可打开浏览器。只交回原始 URI，授权事务由插件持有。 */
  readonly redirect?: HostRedirect
  /** 原子发布，已有目标须报 EEXIST。成功时允许消耗临时文件。 */
  readonly publishExclusive?: (temporary: string, target: string) => Promise<void>
  readonly supportsSubprocess: boolean
}

export interface HostRedirect {
  readonly uri: string
  receive(request: {
    state: string
    timeoutMs: number
    signal: AbortSignal
    ready: () => void
  }): Promise<string>
}
