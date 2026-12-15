import { Button, Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { Activity, ArrowLeft, CircleAlert, Laptop, LoaderCircle, Monitor, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ConfirmAction } from './confirm-action.js'
import { remoteDeviceUnavailable, type RemoteDiagnostics, type RemoteLocalApi } from './remote-api.js'
import { RemoteDeviceStore, type RemoteWorkspaceStore } from './remote-store.js'
import styles from './remote-workspace.module.css'

const navigate = (url: string): void => { window.location.assign(url) }

export function RemoteDeviceDialog({ api, onClose }: { readonly api: RemoteLocalApi; readonly onClose: () => void }): ReactNode {
  const store = useMemo(() => new RemoteDeviceStore(api, navigate), [api])
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const busy = state.kind === 'loading' || (state.kind === 'ready' && state.action.kind !== 'idle')
  return <Modal open onClose={onClose} title="远程工作区" closeLabel="关闭"
    className={styles.deviceDialog ?? ''} contentClassName={styles.dialogContent ?? ''}
    description="打开本人另一台机器的 DSH。工作区、会话和执行都属于所选机器。"
    footer={<div className={styles.actions}>
      <Button variant="outline" icon={<RefreshCw size={16} />} disabled={busy} onClick={() => { void store.refresh() }}>刷新设备</Button>
      <Button variant="outline" onClick={onClose}>取消</Button>
    </div>}>
    <div className={styles.dialog} aria-busy={busy}>
      {state.kind === 'loading' && <div className={styles.empty} role="status"><LoaderCircle className={styles.spin} size={20} />正在读取设备…</div>}
      {state.kind === 'error' && <div className={styles.notice} role="alert"><CircleAlert size={18} />{state.message}</div>}
      {state.kind === 'ready' && <>
        <div className={styles.hostSetting}>
          <div><strong>允许远程访问本机</strong><p>开启后，本账号的其他机器可访问本机 DSH。此开关不影响访问其他机器。</p></div>
          <ConfirmAction title="允许远程访问本机？" description="本账号的其他机器将可打开本机工作区、操作会话和终端。仅在你信任的机器上登录此账号。"
            confirmLabel="允许访问" disabled={busy} onConfirm={() => { void store.setEnabled(true) }}>
            {confirm => <Switch checked={state.enabled} label="允许远程访问本机" disabled={busy}
              onChange={enabled => { if (enabled) confirm(); else void store.setEnabled(false) }} />}
          </ConfirmAction>
        </div>
        {state.message && <div className={styles.notice} role="alert"><CircleAlert size={18} />{state.message}</div>}
        <div className={styles.listTitle}>我的其他设备 <span>{state.devices.length}</span></div>
        {state.devices.length === 0 && <div className={styles.empty}>暂无其他设备。在另一台机器登录同一账号并开启远程访问后，刷新此列表。</div>}
        <ul className={styles.devices} aria-label="我的其他设备">
          {state.devices.map(device => {
            const reason = remoteDeviceUnavailable(device)
            const opening = state.action.kind === 'opening' && state.action.deviceId === device.deviceId
            return <li key={device.deviceId} className={styles.device}>
              <span className={styles.deviceIcon}><Monitor size={20} aria-hidden /></span>
              <div className={styles.deviceInfo}><strong title={device.name}>{device.name}</strong><span>{device.platform} · {reason ?? '可连接'}</span></div>
              <Button variant="outline" size="sm" disabled={busy || reason !== undefined}
                aria-label={`打开 ${device.name} 的远程工作区`} onClick={() => { void store.open(device) }}>
                {opening ? <><LoaderCircle className={styles.spin} size={14} />连接中…</> : '打开'}
              </Button>
            </li>
          })}
        </ul>
      </>}
    </div>
  </Modal>
}

export function RemoteWorkspaceBanner({ store }: { readonly store: RemoteWorkspaceStore }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [details, setDetails] = useState(false)
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined
    const resume = () => { if (document.visibilityState === 'visible' && !pending) void store.resume(false) }
    const changed = () => {
      if (pending !== undefined) return
      pending = setTimeout(() => { pending = undefined; void store.resume(true) }, 500)
    }
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection
    document.addEventListener('visibilitychange', resume)
    document.addEventListener('resume', resume)
    window.addEventListener('online', changed)
    connection?.addEventListener('change', changed)
    return () => {
      clearTimeout(pending)
      document.removeEventListener('visibilitychange', resume)
      document.removeEventListener('resume', resume)
      window.removeEventListener('online', changed)
      connection?.removeEventListener('change', changed)
    }
  }, [store])
  return <div className={styles.banner} data-remote-workspace={store.view.deviceId}>
    <Monitor size={16} aria-hidden />
    <span className={styles.bannerLabel} title={store.view.name}>远程 · {store.view.name}</span>
    <button type="button" className={styles.connection} title="查看连接详情" aria-haspopup="dialog" onClick={() => setDetails(true)} data-connected={state.kind === 'connected'}>{state.kind === 'connected' ? '已连接' : state.kind === 'checking' ? '检查连接中' : state.kind === 'reconnecting' ? '重连中' : '已断开'}<Activity size={14} aria-hidden /></button>
    {details && state.kind === 'connected' && <ConnectionDetails store={store} close={() => setDetails(false)} />}
    <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={() => store.returnLocal()}>返回本机</Button>
  </div>
}

const routes = { relay: '平台中继', lan: '局域网直连', p2p: '点对点直连', turn: 'TURN 中继', webrtc: 'WebRTC' }
const directStates = { policy: '平台要求使用中继', unsupported: '当前环境不支持直连', probing: '正在尝试直连', cooldown: '稍后重试直连', active: 'WebRTC 已启用' }

function traffic(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`
}

function ConnectionDetails({ store, close }: { store: RemoteWorkspaceStore; close(): void }): ReactNode {
  const [revision, refresh] = useState(0)
  const [details, setDetails] = useState<RemoteDiagnostics | null>()
  useEffect(() => {
    const controller = new AbortController()
    setDetails(undefined)
    void store.api.diagnostics(store.view, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]))
      .then(value => { if (!controller.signal.aborted) setDetails(value) })
      .catch(() => { if (!controller.signal.aborted) setDetails(null) })
    return () => controller.abort()
  }, [store, revision])
  const stats = details?.stats
  const rtt = stats?.rttMs
  const quality = rtt == null ? '测量中' : rtt < 100 ? '流畅' : rtt < 300 ? '一般' : '延迟较高'
  const seconds = Math.floor((stats?.connectedMs ?? 0) / 1000)
  return <Modal open onClose={close} title="连接详情" description={store.view.name} closeLabel="关闭"
    className={styles.detailsDialog ?? ''}
    footer={<Button size="sm" variant="outline" icon={<RefreshCw size={14} />} disabled={details === undefined}
      onClick={() => refresh(n => n + 1)}>刷新</Button>}>
    {details === undefined ? <p role="status">正在读取连接信息…</p> : !stats ? <p role="status">暂时无法获取连接信息。</p> :
      <dl className={styles.stats}>
        <dt>传输路径</dt><dd>{routes[stats.route]}</dd>
        <dt>连接策略</dt><dd>{directStates[stats.direct]}</dd>
        <dt>往返延迟</dt><dd>{rtt == null ? quality : `${rtt} ms · ${quality}`}</dd>
        <dt>本次连接</dt><dd>{Math.floor(seconds / 60)} 分 {seconds % 60} 秒</dd>
        <dt>发送 / 接收</dt><dd>{traffic(stats.sentBytes)} / {traffic(stats.receivedBytes)}</dd>
        <dt>等待发送</dt><dd>{stats.queueDepth} 项</dd>
        <dt>自动恢复</dt><dd>{details.recoveries} 次</dd>
      </dl>}
  </Modal>
}

export function RemoteWorkspaceBarrier({ store }: { readonly store: RemoteWorkspaceStore }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (state.kind === 'connected') return null
  const checking = state.kind === 'checking' || state.kind === 'reconnecting'
  return <Modal headless open onClose={() => undefined} title={`远程工作区 · ${store.view.name}`}
    onKeyDownCapture={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation() } }}>
    <div className={styles.barrier} data-remote-blocked>
      <span className={styles.barrierIcon}>{checking ? <LoaderCircle className={styles.spin} size={28} /> : <Monitor size={28} />}</span>
      <p className={styles.eyebrow}>远程工作区</p>
      <h2>{store.view.name}</h2>
      <p role="status">{state.kind === 'checking' ? '正在确认远程连接…' : state.kind === 'reconnecting' ? '正在重新连接，请稍候…' : state.message}</p>
      <p className={styles.secondary}>会话仍属于这台机器。重连会重新加载工作区，之前的操作不会自动重试。</p>
      <div className={styles.actions}>
        <Button variant="outline" icon={<Laptop size={16} />} onClick={() => store.returnLocal()}>返回本机</Button>
        <Button variant="primary" disabled={checking} icon={<RefreshCw size={16} />} onClick={() => { void store.reconnect() }}>{checking ? '连接中…' : '重新连接'}</Button>
      </div>
    </div>
  </Modal>
}

export function InvalidRemoteWorkspace(): ReactNode {
  return <Modal headless open onClose={() => undefined} title="远程工作区不可用">
    <div className={styles.barrier} data-remote-blocked>
      <CircleAlert size={28} />
      <h2>远程工作区不可用</h2>
      <p>此页面的连接信息无效。返回本机后，重新选择设备。</p>
      <Button variant="primary" onClick={() => navigate('/')}>返回本机</Button>
    </div>
  </Modal>
}
