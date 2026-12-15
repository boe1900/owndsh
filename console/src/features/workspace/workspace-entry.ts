import { remoteNetworkProfile, recoverRemoteLink, remoteLinkRetryable, type RemoteDshLink } from '@owndsh/remote-core';
import { getConsoleBootstrap } from '@/api/generated/sdk.gen';
import { loadConsoleBootstrap } from '@/auth/session';
import { connectBrowserWorkspace } from './browser-link';
import { loadNativeAssembly, mountNativeAssembly, type NativeAssembly } from './native-assembly';
import { createNativeUpload } from './native-upload';
import { createNativeTransport } from './native-transport';
import { listWorkspaceDevices, workspaceConnection, disconnectWorkspaceConnection } from './workspace-api';
import { WorkspaceBoundary } from './workspace-boundary';
import { WorkspaceIdentity } from './workspace-identity';
import { installWorkspaceStorage } from './workspace-storage';
import { loadNativeImage } from './native-image';
import { egoCapability, installEgoNetwork } from './ego-network';
import './workspace.css';

const lifetime = new AbortController();
const navigate = (url: string) => { lifetime.abort(); location.assign(url); };
const targetId = (): string => {
  const value = new URLSearchParams(location.search).get('deviceId');
  if (!value || !/^[1-9][0-9]{0,18}$/.test(value)) throw new Error('ENT_REMOTE_UNAVAILABLE');
  return value;
};
const boundary = new WorkspaceBoundary('远程工作区', () => navigate('/'), {
  snapshot: signal => workspaceConnection(targetId(), signal),
  disconnect: (linkId, signal) => disconnectWorkspaceConnection(targetId(), linkId, signal),
});
let identity: WorkspaceIdentity | undefined;
type WorkspaceFeedback = { kind: 'connecting'; message: string }
  | { kind: 'connected' }
  | { kind: 'disconnected'; code: string };
const feedback = (state: WorkspaceFeedback) => {
  identity?.setStatus(state.kind);
  switch (state.kind) {
    case 'connecting': boundary.progress(state.message); break;
    case 'connected': boundary.ready(); break;
    case 'disconnected': boundary.fail(state.code); break;
  }
};
window.addEventListener('pagehide', () => lifetime.abort(), { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

function watchNetwork(link: RemoteDshLink) {
  const { signal } = link;
  const networkChanged = () => link.resume?.(true, remoteNetworkProfile(network?.type));
  const wake = () => { if (!document.hidden) link.resume?.(); };
  const network = (navigator as Navigator & { connection?: EventTarget & { type?: string } }).connection;
  network?.addEventListener('change', networkChanged, { signal });
  window.addEventListener('online', networkChanged, { signal });
  window.addEventListener('focus', wake, { signal });
  document.addEventListener('visibilitychange', wake, { signal });
  document.addEventListener('resume', wake, { signal });
}

async function run(): Promise<void> {
  const deviceId = targetId();
  const bootstrap = await loadConsoleBootstrap();
  const [devices, assembly] = await Promise.all([listWorkspaceDevices(lifetime.signal), loadNativeAssembly(lifetime.signal)]);
  const target = devices.find(device => device.deviceId === deviceId);
  if (!target) throw new Error('ENT_PERMISSION_DENIED');
  document.title = `${target.name} · OwnDsh`;
  installWorkspaceStorage(bootstrap.member.id, deviceId);
  identity = new WorkspaceIdentity(target.name, () => {
    lifetime.abort();
    feedback({ kind: 'disconnected', code: 'ENT_REMOTE_DISCONNECTED' });
  });
  const { signal } = lifetime;
  let closeCode = () => 'ENT_REMOTE_CLOSED';
  const recheckMember = async (signal: AbortSignal) => {
    const fresh = await getConsoleBootstrap({ signal, cache: 'no-store' });
    signal.throwIfAborted();
    if (fresh.response?.status === 401) throw new Error('ENT_AUTH_REQUIRED');
    if (fresh.response?.status === 403) throw new Error('ENT_PERMISSION_DENIED');
    if (!fresh.data) throw new Error(fresh.error?.error?.code ?? 'ENT_PLATFORM_UNAVAILABLE');
    if (fresh.data.data.member.id !== bootstrap.member.id) throw new Error('ENT_REMOTE_MEMBER_CHANGED');
  };
  const dial = async (expectedHostKey?: string, relayOnly = false) => {
    if (expectedHostKey) await recheckMember(signal);
    let closed = 'ENT_REMOTE_CLOSED';
    const next = await connectBrowserWorkspace(deviceId, signal, state => {
      if (state.kind === 'closed') closed = state.code;
      if (state.kind === 'secure' && !signal.aborted) feedback({ kind: 'connecting', message: '正在建立加密连接…' });
    }, { expectedHostKey, relayOnly, recheckMember });
    closeCode = () => closed;
    return next;
  };
  let link = await dial();
  let recoveries = 0;
  let mounted = false;
  let booted = false;
  const ready = () => {
    booted = true;
    if (!link.signal.aborted && !signal.aborted) feedback({ kind: 'connected' });
  };
  while (!signal.aborted) {
    watchNetwork(link);
    identity.setDiagnostics(() => link.stats?.(), recoveries);
    if (!mounted) feedback({ kind: 'connecting', message: '正在打开原生工作区…' });
    const capability = await egoCapability(link).catch(error => {
      if (!link.signal.aborted) throw error;
    });
    if (capability && !link.signal.aborted && !signal.aborted) {
      installEgoNetwork(link, capability);
      if (!mounted) {
        await mount(assembly, () => link, ready);
        mounted = true;
      } else {
        if (capability.state === 'available') window.dispatchEvent(new Event('owndsh-ego-resume'));
        if (booted) ready();
      }
    }
    if (!link.signal.aborted) await new Promise<void>(resolve => link.signal.addEventListener('abort', () => resolve(), { once: true }));
    if (signal.aborted) return;
    if (!remoteLinkRetryable(link)) throw new Error(closeCode());
    feedback({ kind: 'connecting', message: '连接已中断，正在重新连接设备…' });
    link = await recoverRemoteLink(link, signal, dial);
    recoveries++;
  }
}

async function mount(assembly: NativeAssembly, getLink: () => RemoteDshLink, ready: () => void) {
  Object.defineProperty(window, '__DSH_TRANSPORT__', { configurable: true, value: createNativeTransport(getLink, assembly) });
  Object.defineProperty(window, '__DSH_FILE_UPLOAD__', { configurable: true, value: createNativeUpload(getLink) });
  Object.defineProperty(window, '__OWNDSH_NATIVE_IMAGE__', { configurable: true, value: (url: string, signal: AbortSignal) => loadNativeImage(getLink(), url, signal) });
  Object.defineProperty(window, '__OWNDSH_NATIVE_BOOT_FAILED__', { configurable: true, value: () => {
    feedback({ kind: 'disconnected', code: 'ENT_REMOTE_UI_UNAVAILABLE' }); lifetime.abort();
  } });
  Object.defineProperty(window, '__OWNDSH_NATIVE_BOOT__', { configurable: true, value: ready });
  await mountNativeAssembly(assembly, lifetime.signal);
}

void run().catch((error: unknown) => {
  if (lifetime.signal.aborted) return;
  const code = error instanceof Error && /^ENT_[A-Z_]+$/.test(error.message) ? error.message : 'ENT_REMOTE_UI_UNAVAILABLE';
  feedback({ kind: 'disconnected', code });
  lifetime.abort();
});
