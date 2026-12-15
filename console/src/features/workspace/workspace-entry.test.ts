import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, type RemoteDshLink } from '@owndsh/remote-core';
import type { connectBrowserWorkspace, WorkspaceLinkState } from './browser-link';
import type { createNativeTransport } from './native-transport';

const mocks = vi.hoisted(() => ({
  dial: vi.fn<typeof connectBrowserWorkspace>(),
  bootstrap: vi.fn(),
  mount: vi.fn(),
  ego: vi.fn(),
  disconnect: vi.fn(),
  storage: vi.fn(),
}));
vi.mock('@/auth/session', () => ({ loadConsoleBootstrap: async () => ({ member: { id: 'owner' } }) }));
vi.mock('@/api/generated/sdk.gen', () => ({ getConsoleBootstrap: mocks.bootstrap }));
vi.mock('./workspace-api', () => ({
  listWorkspaceDevices: async () => [{ name: 'Office', deviceId: '1' }],
  disconnectWorkspaceConnection: mocks.disconnect,
  workspaceConnection: vi.fn(),
}));
vi.mock('./workspace-storage', () => ({ installWorkspaceStorage: mocks.storage }));
vi.mock('./native-assembly', () => ({
  loadNativeAssembly: async () => ({ metadata: {} }),
  createBundleLoader: () => vi.fn(),
  mountNativeAssembly: mocks.mount,
}));
vi.mock('./browser-link', () => ({ connectBrowserWorkspace: mocks.dial }));
vi.mock('./ego-network', () => ({ egoCapability: async () => ({ state: 'available' }), installEgoNetwork: mocks.ego }));

const globals = window as unknown as {
  __OWNDSH_NATIVE_BOOT__(): void;
  __DSH_TRANSPORT__: ReturnType<typeof createNativeTransport>;
};
const status = () => document.querySelector<HTMLElement>('.owndsh-workspace-status')?.dataset.status;
function generation(id: string) {
  const controller = new AbortController();
  const link: RemoteDshLink = {
    id, linkId: id, deviceId: '1', hostPublicKey: 'key', signal: controller.signal,
    fetch: vi.fn(async () => new Response(id)),
    openMux: vi.fn(), resume: vi.fn(), close: vi.fn(() => controller.abort()),
  };
  let report: (state: WorkspaceLinkState) => void;
  mocks.dial.mockImplementationOnce(async (_id, signal, onState) => {
    signal.addEventListener('abort', () => link.close(), { once: true });
    report = onState;
    return link;
  });
  return { link, lose(reason: string, code = reason) {
    controller.abort(new Error(reason));
    report({ kind: 'closed', code });
  } };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  window.history.replaceState(null, '', '/workspace.html?deviceId=1');
  document.body.innerHTML = '<div id="root"></div>';
  mocks.bootstrap.mockResolvedValue({ data: { data: { member: { id: 'owner' } } } });
  mocks.mount.mockImplementation(() => globals.__OWNDSH_NATIVE_BOOT__());
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.useRealTimers();
  expect(mocks.disconnect).not.toHaveBeenCalled();
});

async function boot() {
  const first = generation('first');
  await import('./workspace-entry');
  await vi.advanceTimersByTimeAsync(0);
  expect(status()).toBe('connected');
  expect(mocks.bootstrap).not.toHaveBeenCalled();
  return first;
}

describe('workspace link recovery', () => {
  it.each([['ENT_REMOTE_DIRECT_LOST', true], ['ENT_REMOTE_NETWORK', false]] as const)(
    'rechecks membership and swaps the link without remounting on %s', async (reason, relayOnly) => {
      const first = await boot();
      const second = generation('second');
      const transport = globals.__DSH_TRANSPORT__;
      const resume = vi.fn();
      window.addEventListener('owndsh-ego-resume', resume, { once: true });
      first.lose(reason);
      await vi.advanceTimersByTimeAsync(0);
      expect(status()).toBe('connecting');
      await expect(transport.fetch('/api/session/prompt', { method: 'POST' })).rejects.toThrow(reason);
      await vi.advanceTimersByTimeAsync(800);
      expect(mocks.bootstrap).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), cache: 'no-store' });
      expect(mocks.dial).toHaveBeenLastCalledWith('1', expect.any(AbortSignal), expect.any(Function), { expectedHostKey: 'key', relayOnly, recheckMember: expect.any(Function) });
      expect(mocks.mount).toHaveBeenCalledOnce();
      expect(resume).toHaveBeenCalledOnce();
      expect(mocks.storage).toHaveBeenCalledOnce();
      expect(mocks.ego).toHaveBeenLastCalledWith(second.link, { state: 'available' });
      expect(first.link.fetch).not.toHaveBeenCalled();
      expect(second.link.fetch).not.toHaveBeenCalled();
      expect(await (await transport.fetch('/api/session/list', { method: 'GET' })).text()).toBe('second');
      expect(status()).toBe('connected');
      second.lose('ENT_REMOTE_CLOSED', 'ENT_REMOTE_TAKEN_OVER');
      await vi.runAllTimersAsync();
      expect(status()).toBe('disconnected');
      expect(document.body.textContent).toContain('此连接已被另一个远程页面断开');
      expect(mocks.dial).toHaveBeenCalledTimes(2);
    });

  it('checks the active generation on network changes and wake, removing stale listeners', async () => {
    const first = await boot();
    const second = generation('second');
    window.dispatchEvent(new Event('online'));
    expect(first.link.resume).toHaveBeenCalledWith(true, expect.anything());
    document.dispatchEvent(new Event('visibilitychange'));
    expect(first.link.resume).toHaveBeenCalledTimes(2);
    first.lose('ENT_REMOTE_NETWORK');
    await vi.advanceTimersByTimeAsync(800);
    document.dispatchEvent(new Event('resume'));
    expect(first.link.resume).toHaveBeenCalledTimes(2);
    expect(second.link.resume).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('online'));
    expect(second.link.resume).toHaveBeenCalledOnce();
  });

  it('stops before requesting a ticket if membership changed', async () => {
    const first = await boot();
    mocks.bootstrap.mockResolvedValue({ data: { data: { member: { id: 'another' } } } });
    first.lose('ENT_REMOTE_NETWORK');
    await vi.runAllTimersAsync();
    expect(mocks.dial).toHaveBeenCalledOnce();
    expect(status()).toBe('disconnected');
    expect(document.body.textContent).toContain('登录账号已切换');
  });

  it('does not take over a busy device', async () => {
    const first = await boot();
    mocks.dial.mockRejectedValue(new Error('ENT_REMOTE_BUSY'));
    first.lose('ENT_REMOTE_NETWORK');
    await vi.runAllTimersAsync();
    expect(mocks.dial).toHaveBeenCalledTimes(2);
    expect(status()).toBe('disconnected');
    expect(document.body.textContent).toContain('另一个远程页面使用');
  });

  it('bounds retries and checks membership afresh on every attempt', async () => {
    const first = await boot();
    mocks.dial.mockRejectedValue(new Error('ENT_PLATFORM_UNAVAILABLE'));
    first.lose('ENT_REMOTE_NETWORK');
    await vi.runAllTimersAsync();
    expect(mocks.bootstrap).toHaveBeenCalledTimes(6);
    expect(mocks.dial).toHaveBeenCalledTimes(7);
    expect(status()).toBe('disconnected');
  });

  it('cancels retry on navigation even if an account check completes late', async () => {
    const first = await boot();
    const fresh = deferred<unknown>();
    mocks.bootstrap.mockReturnValue(fresh.promise);
    first.lose('ENT_REMOTE_NETWORK');
    await vi.advanceTimersByTimeAsync(800);
    expect(mocks.bootstrap).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('pagehide'));
    fresh.resolve({ data: { data: { member: { id: 'owner' } } } });
    await vi.runAllTimersAsync();
    expect(mocks.dial).toHaveBeenCalledOnce();
  });
});
