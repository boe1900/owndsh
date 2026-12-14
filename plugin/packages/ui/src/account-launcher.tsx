import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { LogOut, Monitor, Settings, UserRound } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { EnterpriseAccountStore } from './account-store.js'
import { enterpriseAccessBlocked, LogoutConfirmation } from './account-view.js'
import styles from './account-launcher.module.css'
import type { RemoteLocalApi } from './remote-api.js'
import { RemoteDeviceDialog } from './remote-workspace.js'

interface AccountLauncherProps {
  readonly store: EnterpriseAccountStore
  readonly remoteApi: RemoteLocalApi
  readonly wide: boolean
  readonly openSettings: () => void
  readonly settingsShortcut?: { readonly keys: readonly string[]; readonly aria?: string }
}

export function EnterpriseAccountLauncher({ store, remoteApi, wide, openSettings, settingsShortcut }: AccountLauncherProps): ReactNode {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const user = enterpriseAccessBlocked(snapshot.status?.state) ? undefined : snapshot.status?.user
  const label = user?.displayName || user?.username || 'OwnDsh 账号'
  const [open, setOpen] = useState(false)
  const [remoteOpen, setRemoteOpen] = useState(false)
  useEffect(() => { setRemoteOpen(false) }, [snapshot.status?.platformUrl, user?.id])
  const trigger = useRef<HTMLButtonElement>(null)

  return <div className={styles.root}>
    <LogoutConfirmation store={store} disabled={snapshot.busy !== undefined}>{confirmLogout => <Menu
      open={open} side="top" portal autoFocus className={styles.anchor}
      anchor={<button ref={trigger} type="button" className={styles.trigger} data-collapsed={!wide}
        aria-label={`账号菜单：${label}`} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(value => !value)}>
        <span className={styles.avatar} aria-hidden="true">{user ? Array.from(label)[0]?.toLocaleUpperCase() : <UserRound size={16} />}</span>
        {wide && <span className={styles.label}>{label}</span>}
      </button>}
      items={[
        { id: 'settings', label: '设置', icon: <Settings aria-hidden size={16} />, ...(settingsShortcut ? { shortcut: settingsShortcut } : {}) },
        ...(user ? [{ id: 'remote', label: '远程工作区', icon: <Monitor aria-hidden size={16} />, disabled: snapshot.busy !== undefined }] : []),
        ...(user ? [{ id: 'logout', label: '退出登录', icon: <LogOut aria-hidden size={16} />, disabled: snapshot.busy !== undefined }] : []),
      ]}
      onClose={() => setOpen(false)}
      onSelect={id => {
        setOpen(false)
        trigger.current?.focus()
        if (id === 'settings') openSettings()
        if (id === 'remote' && user) setRemoteOpen(true)
        if (id === 'logout') confirmLogout()
      }}
    />}</LogoutConfirmation>
    {remoteOpen && user && <RemoteDeviceDialog key={`${snapshot.status?.platformUrl}:${user.id}`} api={remoteApi} onClose={() => setRemoteOpen(false)} />}
  </div>
}
