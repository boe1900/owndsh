"""Validate every recorded trial and generate the Markdown evidence tables."""
import json
import math
import sys
from pathlib import Path
from statistics import median

root = Path(sys.argv[1])
variants = ['own', 'remote', 'free']


def read(name):
    with (root / name).open() as f:
        return [json.loads(line) for line in f]


def check(condition, context):
    if not condition:
        raise ValueError(f'Incomplete or inconsistent results: {context}')


def table(heading, data, rounds, metrics, columns=variants[:2]):
    rows = {}
    for x in data:
        key = (x['variant'], x['n'])
        check(key not in rows and x.get('ok', True), (heading, key))
        rows[key] = x
    check(set(rows) == {(v, i) for v in columns for i in range(rounds)}, heading)
    print(f'\n## {heading} · {rounds} 轮\n')
    print('| 指标 | OwnDsh | Remote | Remote 去限速 | OwnDsh 优于默认的轮数 |')
    print('| --- | --- | --- | --- | --- |')
    for name, getter in metrics.items():
        groups = []
        for v in columns:
            values = [getter(rows[v, i]) for i in range(rounds)]
            check(all(math.isfinite(x) and x >= 0 for x in values), (heading, name, v))
            groups.append(values)
        cells = [f'{median(g):,.2f} ({min(g):,.2f}–{max(g):,.2f})' for g in groups]
        if len(cells) == 2:
            cells.append('—')
        wins = sum(a > b if 'Mbps' in name else a < b for a, b in zip(*groups[:2]))
        print('|', ' | '.join([name, *cells, f'{wins}/{rounds}']), '|')


def p95(values):
    return sorted(values)[math.ceil(0.95 * len(values)) - 1]


def adapters(name, rounds, size):
    data = read(name + '.jsonl')
    for r in data:
        check(r['ok'] and r['calls'] == 145 and len(r['idle']) == len(r['mixed']) == 24, name)
        check(math.isclose(r['mbps'] * r['ms'] * 1000, 96 * size * 8), name)
    metrics = {
        '首个完整响应 ms': lambda r: r['firstMs'],
        '空闲请求中位 ms': lambda r: median(r['idle']),
        '空闲请求 P95 ms': lambda r: p95(r['idle']),
        '混载小请求 P95 ms': lambda r: p95(r['mixed']),
        '传输耗时 ms': lambda r: r['ms'],
        '有效吞吐 Mbps': lambda r: r['mbps'],
    }
    title = {'gateway': '实际网关', 'stages': '实际网关复测', 'delayed': '实际网关加延迟', 'rtc': '原生 WebRTC 适配器'}
    table(title[name], data, rounds, metrics)
    if name == 'delayed':
        check(all(x['legMs'] == 12 and median(x['idle']) >= 44 for x in data), name)
    if name in ('stages', 'delayed'):
        print('\nOwnDsh 首次响应分段耗时，单位为毫秒。分段中位数不能直接相加。\n')
        for r in data:
            check(abs(sum(r['stages'].values()) - r['firstMs']) < 1, 'stage sum')
        for key in ['keyMs', 'ticketMs', 'controlMs', 'readyMs', 'responseMs']:
            values = [r['stages'][key] for r in data if r['variant'] == 'own']
            print(f'- `{key}` {median(values):.2f} ({min(values):.2f}–{max(values):.2f})')


def matrix():
    profiles = {'raw': ('回环', 256), 'lan': ('局域网', 128), 'wan': ('普通广域网', 96),
                'far': ('远距离', 64), 'jitter': ('抖动', 32), 'many': ('16 对连接', 32),
                'weak': ('极弱网', 8), 'break': ('短时断网', 0)}
    data = read('matrix.jsonl') + read('loss.jsonl')
    check(len(data) == 180 and all(x['mode'] in profiles and x['ok'] for x in data), 'matrix')
    for mode, (title, chunks) in profiles.items():
        rows = [x for x in data if x['mode'] == mode]
        if mode == 'break':
            check(all(x['blocked']['drops'] > 0 and x['blackoutMs'] >= 1200 for x in rows), mode)
            table(title, rows, 6, {'恢复后原请求完成 ms': lambda r: r['afterRestoreMs'],
                                   '另建连接至首响应 ms': lambda r: r['newSessionMs']})
            continue
        weak = mode == 'weak'
        count = 16 if mode == 'many' else 1
        for x in rows:
            check(x['count'] == count and x['fileBytes'] == count * chunks * 32768, mode)
            check(len(x['times']) == count * chunks // (2 if weak else 4), mode)
            check(math.isclose(x['mbps'] * x['ms'] * 1000, x['fileBytes'] * 8), mode)
            if weak:
                check(x['dataDrops'] > 0, mode)
        metrics = {
            '有效吞吐 Mbps': lambda x: x['mbps'],
            '传输耗时 ms': lambda x: x['ms'],
            '混载小请求中位 ms': lambda x: median(x['times']),
            '混载小请求最大值 ms' if chunks < 80 and count == 1 else '混载小请求 P95 ms':
                lambda x: p95(x['times']),
            '首个完整响应 ms': lambda x: x['firstMs'],
            '进程 CPU ms': lambda x: x['cpuMs'],
            '进程峰值 RSS MiB': lambda x: x['maxRSS'] / 1024,
            '双向应用帧 KiB': lambda x: x['wireBytes'] / 1024,
        }
        table(title, rows, 30 if weak else 6, metrics, variants[:2] if weak else variants)
        if weak:
            for v in variants[:2]:
                items = [x for x in rows if x['variant'] == v]
                drops = sum(x['dataDrops'] for x in items)
                total = drops + sum(x['dataPackets'] for x in items)
                probes = [t for x in items for t in x['times']]
                print(f'\n{v} 数据阶段丢弃 {drops}/{total} 个包。合并 {len(probes)} 次探测的 P95 为 {p95(probes):.2f} ms。')


def micro():
    data = read('loop.ndjson')
    check(len(data) == 36, 'micro')
    for mode, label in [('small', '小包'), ('bulk', '大包'), ('mixed', '混合包')]:
        rows = [r for r in data if r['workload'] == mode]
        for r in rows:
            check(r['received'] == (4096 if mode == 'small' else 512), mode)
            if r['variant'] == 'owndsh':
                r['variant'] = 'own'
        metrics = {'耗时 ms': lambda r: r['ms'], 'CPU ms': lambda r: r['cpuMs'],
                   '单向应用帧 KiB': lambda r: r['wireBytes'] / 1024}
        if mode != 'bulk':
            metrics['单向小包 P95 ms'] = lambda r: r['smallP95']
        table('透明转发 · ' + label, rows, 6, metrics)


def soak():
    print('\n## 两小时单连接\n')
    for v in variants[:2]:
        *samples, end = read(v + '-soak.ndjson')
        check(end.get('ok') and end['elapsedMs'] >= 7200000 and end['replies'] == 7200, v)
        check([r['tick'] for r in samples] == list(range(60, 7201, 60)), v)
        check(all(r['tick'] == r['replies'] and r['variant'] == v for r in samples), v)
        rss = [r['rss'] / 2**20 for r in samples]
        print(f"- {v} 完成 {end['replies']} 次，最慢 {end['maxMs']:.2f} ms，每分钟 RSS "
              f"{min(rss):.2f}–{max(rss):.2f} MiB，末次 {rss[-1]:.2f} MiB。")


print('# 逐组统计\n\n每格给出各轮中位数和最小至最大值。吞吐越高越好，其余数值越低越好。'
      '轮数按相同轮号比较，仅描述方向。每轮 P95 取排序后第 ⌈0.95 × 样本数⌉ 个值，少于 20 个时标为最大值。')
adapters('gateway', 6, 32768)
adapters('stages', 12, 32768)
adapters('delayed', 6, 32768)
adapters('rtc', 6, 16384)
matrix()
micro()
soak()
