import json,statistics as st, pathlib,math
r=pathlib.Path(__file__).resolve().parent
def read(f,n):
 rows=list(map(json.loads,(r/(f+'.jsonl')).read_text().splitlines()))
 assert len(rows)==2*n
 assert {(x['variant'],x['n']) for x in rows}=={(v,i) for v in ('own','remote') for i in range(n)}
 for row in rows:
  assert row['ok'] and row['calls']==145 and row['legMs']==12
  assert len(row['mixed'])==len(row['idle'])==24
  assert math.isclose(row['mbps']*row['ms']*1000,96*32768*8)
 return rows
before=read('before',6)
after=read('yield',8)+read('confirm',8)
a=[x for x in before if x['variant']=='own']
b=[x for x in after if x['variant']=='own']
c=[x for x in after if x['variant']=='remote']
print('| 操作 | 改动前 6 轮 | 改动后 16 轮 | Remote 16 轮 | 新版相对旧版耗时变化 |')
print('| --- | --- | --- | --- | --- |')
for label,fn in [('首个完整响应',lambda x:x['firstMs']),('控制连接完成到通道可用',lambda x:x['stages']['readyMs']),('空闲请求中位',lambda x:st.median(x['idle'])),('空闲请求 P95',lambda x:sorted(x['idle'])[-2]),('混载小请求 P95',lambda x:sorted(x['mixed'])[-2]),('读完 3 MiB',lambda x:x['ms'])]:
 values=[[fn(r) for r in g] for g in (a,b,c)]
 cells=[f'{st.median(g):.1f} ({min(g):.1f}–{max(g):.1f})' for g in values]
 if '通道' in label:cells[2]='流程不同'
 print('|',' | '.join([label,*cells,f'{st.median(values[1])/st.median(values[0])-1:+.1%}']),'|')
print()
print('按相同轮号比较，OwnDsh 在 16 轮中有',sum(sorted(x['mixed'])[-2]<sorted(y['mixed'])[-2] for x,y in zip(b,c)), '轮混载小请求 P95 较低。')
