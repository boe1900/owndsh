import type { RemoteLinkStats } from '@owndsh/contracts';

export type WorkspaceStatus = 'connecting' | 'connected' | 'disconnected';

const statusLabels = { connecting: '正在连接', connected: '已连接', disconnected: '连接已断开' } satisfies Record<WorkspaceStatus, string>;
const routes = { relay: '网关中继', webrtc: 'WebRTC', lan: '局域网直连', p2p: 'P2P 直连', turn: 'TURN 中继' } satisfies Record<RemoteLinkStats['route'], string>;
const relayReasons = { policy: '网关仅允许中继', unsupported: '当前环境不支持直连', probing: '正在尝试直连', cooldown: '稍后将重试直连', active: '' } satisfies Record<RemoteLinkStats['direct'], string>;

function bytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(unit && value < 100 ? 1 : 0)} ${units[unit]}`;
}
function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export class WorkspaceIdentity {
  private readonly status = document.createElement('span');
  private readonly toggle = document.createElement('button');
  private readonly panel = document.createElement('section');
  private readonly disconnect = document.createElement('button');
  private details?: AbortController;
  private stats?: () => RemoteLinkStats | undefined;
  private recoveries = 0;

  constructor(name: string, disconnect: () => void) {
    const element = document.createElement('header');
    element.className = 'owndsh-workspace-identity';
    element.setAttribute('aria-label', '远程设备');
    const device = document.createElement('span');
    device.className = 'owndsh-workspace-device';
    device.textContent = name;
    device.title = name;
    this.status.className = 'owndsh-workspace-status';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.panel.id = 'owndsh-connection-details';
    this.panel.setAttribute('aria-label', '连接详情');
    this.panel.hidden = true;
    this.toggle.className = 'owndsh-connection-toggle';
    this.toggle.type = 'button';
    this.toggle.title = '连接详情';
    this.toggle.setAttribute('aria-controls', this.panel.id);
    this.toggle.setAttribute('aria-expanded', 'false');
    this.toggle.append(this.status);
    this.toggle.onclick = () => this.details ? this.details.abort() : this.showDetails();
    const consoleLink = document.createElement('a');
    consoleLink.href = '/';
    consoleLink.target = '_blank';
    consoleLink.rel = 'noopener noreferrer';
    consoleLink.textContent = '管控台 ↗';
    consoleLink.setAttribute('aria-label', '在新标签页打开管控台');
    this.disconnect.type = 'button';
    this.disconnect.textContent = '断开连接';
    this.disconnect.onclick = disconnect;
    element.append(device, this.toggle, this.panel, this.disconnect, consoleLink);
    document.body.prepend(element);
    document.body.classList.add('owndsh-has-workspace-identity');
    this.setStatus('connecting');
  }

  setDiagnostics(stats: () => RemoteLinkStats | undefined, recoveries: number): void {
    this.stats = stats;
    this.recoveries = recoveries;
  }

  setStatus(status: WorkspaceStatus): void {
    this.status.dataset.status = status;
    this.status.textContent = statusLabels[status];
    this.toggle.setAttribute('aria-label', statusLabels[status] + '，连接详情');
    this.toggle.disabled = status !== 'connected';
    this.disconnect.disabled = status !== 'connected';
    if (status !== 'connected') this.details?.abort();
  }

  private showDetails(): void {
    const scope = this.details = new AbortController();
    const { signal } = scope;
    let previous: RemoteLinkStats | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const title = document.createElement('strong');
    const reason = document.createElement('small');
    const list = document.createElement('dl');
    const labels = ['往返延迟', '待发送', '↓ 接收速率', '↑ 发送速率', '已接收', '已发送', '本次连接', '自动重连'];
    const values = labels.map(label => {
      const group = document.createElement('div');
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = label;
      group.append(term, detail);
      list.append(group);
      return detail;
    });
    this.panel.replaceChildren(title, reason, list);
    const refresh = () => {
      clearTimeout(timer);
      if (document.hidden) { previous = undefined; return; }
      const stats = this.stats?.();
      if (!stats) { this.panel.textContent = '连接详情暂不可用'; return; }
      const elapsed = previous ? (stats.connectedMs - previous.connectedMs) / 1000 : 0;
      const rate = (key: 'sentBytes' | 'receivedBytes') => previous && elapsed > 0
        ? bytes(Math.max(0, stats[key] - previous[key]) / elapsed) + '/s' : '—';
      title.textContent = routes[stats.route];
      reason.textContent = stats.route === 'relay' ? relayReasons[stats.direct] : '';
      const current = [
        stats.rttMs === null ? '—' : Math.round(stats.rttMs) + ' ms', stats.queueDepth + ' 帧',
        rate('receivedBytes'), rate('sentBytes'), bytes(stats.receivedBytes), bytes(stats.sentBytes),
        duration(stats.connectedMs), this.recoveries + ' 次',
      ];
      values.forEach((node, index) => {
        if (node.textContent !== current[index]) node.textContent = current[index];
      });
      previous = stats;
      timer = setTimeout(refresh, 1000);
    };
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !this.panel.contains(event.target) && !this.toggle.contains(event.target)) scope.abort();
    };
    document.addEventListener('pointerdown', dismiss, { signal, capture: true });
    document.addEventListener('focusin', dismiss, { signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') { scope.abort(); this.toggle.focus(); }
    }, { signal });
    document.addEventListener('visibilitychange', refresh, { signal });
    window.addEventListener('pagehide', () => scope.abort(), { signal });
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      this.details = undefined;
      this.toggle.setAttribute('aria-expanded', 'false');
      this.panel.hidden = true;
    }, { once: true });
    this.toggle.setAttribute('aria-expanded', 'true');
    this.panel.hidden = false;
    refresh();
  }
}
