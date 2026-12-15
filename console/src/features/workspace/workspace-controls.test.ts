import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceBoundary } from './workspace-boundary';
import { WorkspaceIdentity } from './workspace-identity';

const button = (label: string): HTMLButtonElement => {
  const result = [...document.querySelectorAll('button')].find(element => element.textContent === label);
  if (!result) throw new Error(`missing ${label}`);
  return result;
};
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

beforeEach(() => {
  document.body.innerHTML = '<div id="root"><button>原生操作</button></div>';
  vi.stubGlobal('location', { reload: vi.fn() });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); } },
  });
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close'); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

function fixture() {
  const snapshot = vi.fn(async (_signal: AbortSignal): Promise<string | null> => 'old-link');
  const disconnect = vi.fn(async (_linkId: string, _signal: AbortSignal): Promise<void> => {});
  const boundary = new WorkspaceBoundary('测试设备', vi.fn(), { snapshot, disconnect });
  boundary.fail('ENT_REMOTE_BUSY');
  return { snapshot, disconnect, boundary };
}

describe('workspace connection controls', () => {
  it.each([
    ['ENT_AUTH_REQUIRED', '登录已失效，请重新登录。'],
    ['ENT_REMOTE_UNAVAILABLE', '设备当前不在线。'],
    ['UNEXPECTED_FAILURE', '远程连接出现异常，请确认设备在线且已开启远控后重试。'],
  ])('shows an actionable connection error for %s', (code, message) => {
    const { boundary } = fixture();
    boundary.fail(code);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(button('重新连接').hidden).toBe(false);
    expect(button('断开旧连接并连接').hidden).toBe(true);
  });

  it('blocks incompatible Host versions with an actionable upgrade message', () => {
    const { boundary } = fixture();
    boundary.fail('ENT_REMOTE_DSH_VERSION');
    expect(document.body.textContent).toContain('请将设备上的 DSH 和 OwnDsh 插件升级');
    expect(document.getElementById('root')?.inert).toBe(true);
    expect(button('断开旧连接并连接').hidden).toBe(true);
    expect(vi.mocked(location.reload)).not.toHaveBeenCalled();
  });
  it('blocks native keyboard interaction until ready and exposes disconnect only while connected', () => {
    const { boundary } = fixture();
    expect(document.getElementById('root')?.inert).toBe(true);
    boundary.ready();
    expect(document.getElementById('root')?.inert).toBe(false);
    const disconnect = vi.fn();
    const identity = new WorkspaceIdentity('设备', disconnect);
    expect(button('断开连接').disabled).toBe(true);
    identity.setStatus('connected'); button('断开连接').click();
    expect(disconnect).toHaveBeenCalledTimes(1);
    identity.setStatus('disconnected'); boundary.fail('ENT_REMOTE_DISCONNECTED');
    expect(button('断开连接').disabled).toBe(true);
    expect(document.body.textContent).toContain('已主动断开连接');
    expect(document.getElementById('root')?.inert).toBe(true);
    expect(vi.mocked(location.reload)).not.toHaveBeenCalled();
  });

  it('samples transfer rates only while details are visible, and never renders raw transport fields', () => {
    vi.useFakeTimers();
    const stats = {
      route: 'relay' as const, direct: 'cooldown' as const, sentBytes: 128, receivedBytes: 1024,
      connectedMs: 61_000, rttMs: 42, queueDepth: 0, secret: 'secret-transport-value',
    };
    const read = vi.fn(() => ({ ...stats }));
    const identity = new WorkspaceIdentity('设备', vi.fn());
    identity.setDiagnostics(read, 2);
    identity.setStatus('connected');
    const toggle = button('已连接');
    const panel = document.getElementById('owndsh-connection-details')!;
    expect(read).not.toHaveBeenCalled();
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.textContent).toContain('网关中继');
    expect(panel.textContent).toContain('稍后将重试直连');
    expect(panel.textContent).toContain('42 ms');
    expect(panel.textContent).toContain('00:01:01');
    expect(panel.textContent).toContain('2 次');
    expect(panel.innerHTML).not.toContain(stats.secret);
    stats.connectedMs += 1000;
    stats.receivedBytes += 2048;
    vi.advanceTimersByTime(1000);
    expect(panel.textContent).toContain('2.0 KB/s');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5000);
    expect(read).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(read).toHaveBeenCalledTimes(3);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(panel.hidden).toBe(true);
    toggle.click();
    identity.setStatus('connecting');
    expect(panel.hidden).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('loads one fresh snapshot and cancellation never disconnects it', async () => {
    const { snapshot, disconnect } = fixture();
    button('断开旧连接并连接').click(); button('断开旧连接并连接').click();
    await settle();
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls[0]?.[0].aborted).toBe(false);
    expect(document.querySelector('dialog')?.open).toBe(true);
    button('取消').click();
    expect(disconnect).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')?.open).toBe(false);
    snapshot.mockResolvedValueOnce('replacement');
    button('断开旧连接并连接').click(); await settle();
    button('断开并连接').click(); await settle();
    expect(disconnect.mock.calls[0]?.[0]).toBe('replacement');
    expect(vi.mocked(location.reload)).toHaveBeenCalledTimes(1);
  });

  it('confirms the exact snapshot once and prevents duplicate disconnects', async () => {
    const { disconnect } = fixture();
    let finish: (() => void) | undefined;
    disconnect.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    button('断开旧连接并连接').click(); await settle();
    button('断开并连接').click(); button('断开并连接').click();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(disconnect.mock.calls[0]?.[0]).toBe('old-link');
    expect(button('取消').disabled).toBe(true);
    expect(vi.mocked(location.reload)).not.toHaveBeenCalled();
    finish?.(); await settle();
    expect(vi.mocked(location.reload)).toHaveBeenCalledTimes(1);
  });

  it('requires a fresh confirmation after the connection changed and reports failures', async () => {
    const { snapshot, disconnect } = fixture();
    disconnect.mockRejectedValueOnce(new Error('ENT_REMOTE_BUSY'));
    button('断开旧连接并连接').click(); await settle();
    button('断开并连接').click(); await settle();
    expect(document.body.textContent).toContain('连接已发生变化');
    expect(vi.mocked(location.reload)).not.toHaveBeenCalled();
    snapshot.mockResolvedValueOnce('new-link');
    button('断开旧连接并连接').click(); await settle();
    expect(disconnect).toHaveBeenCalledTimes(1);
    button('断开并连接').click(); await settle();
    expect(disconnect.mock.calls[1]?.[0]).toBe('new-link');
    expect(vi.mocked(location.reload)).toHaveBeenCalledTimes(1);
  });

  it('reconnects without a destructive request if the prior connection already left', async () => {
    const { snapshot, disconnect } = fixture(); snapshot.mockResolvedValueOnce(null);
    button('断开旧连接并连接').click(); await settle();
    expect(disconnect).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')?.open).toBe(false);
    expect(vi.mocked(location.reload)).toHaveBeenCalledTimes(1);
  });
});
