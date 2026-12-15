import { expect, it, vi } from 'vitest'
import { deferred, type CarrierFrame } from '../src/index.js'
import { LinkWriteQueue } from '../src/write-queue.js'

const file = (id: string): CarrierFrame => ({ kind: 'data', id, bytes: new Uint8Array(32_768), last: true })
const small = (id: string): CarrierFrame => ({ kind: 'end', id })

it('keeps channel order and a switch boundary while guaranteeing bulk progress', async () => {
  const sent: string[] = []
  const queue = new LinkWriteQueue(async frame => { sent.push('id' in frame ? frame.kind + frame.id : frame.kind) }, vi.fn())
  const ops = [file('a'), file('b'), small('a'), ...['1','2','3','4','5','6'].map(small),
    { kind: 'rtc.switch', generation: 1 } as const, small('c')]
  await Promise.all(ops.map(frame => queue.send(frame, frame.kind === 'data' ? 'bulk' : 'standard')))
  expect(sent).toEqual(['end1','end2','end3','end4','dataa','enda','end5','end6','datab','rtc.switch','endc'])
  expect(queue.depth).toBe(0)
})

it('fails queued work exactly once if a send fails, without replaying', async () => {
  const blocked = deferred<void>(), fail = vi.fn()
  const send = vi.fn(() => blocked.promise)
  const queue = new LinkWriteQueue(send, fail)
  const results = Promise.allSettled([queue.send(small('a'), 'standard'), queue.send(small('b'), 'standard')])
  await Promise.resolve()
  blocked.reject(new Error('write failed'))
  expect((await results).map(result => result.status)).toEqual(['rejected', 'rejected'])
  expect(fail).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
  expect(queue.depth).toBe(0)
})

it('adapts to sustained socket pressure and recovers without exceeding the hard limit', async () => {
  const { SendWindow } = await import('../src/send-window.js')
  const buffer = new SendWindow()
  const initial = buffer.allowance(32_768)
  buffer.drained(100)
  expect(buffer.allowance(32_768)).toBeLessThan(initial)
  for (let i = 0; i < 100; i++) buffer.drained(150)
  expect(buffer.allowance(65_576)).toBeGreaterThan(0)
  expect(buffer.allowance(200) + 200).toBeGreaterThan(buffer.allowance(32_768) + 32_768)
  for (let i = 0; i < 100; i++) buffer.drained(10)
  expect(buffer.allowance(200) + 200).toBe(512 * 1024)
})

it('selects small interactive commands ahead of queued file chunks and ordinary metadata', async () => {
  const { httpTraffic, priorityOf } = await import('../src/write-queue.js')
  const sent: string[] = []
  const queue = new LinkWriteQueue(async frame => { if ('id' in frame) sent.push(frame.id) }, vi.fn())
  const ops = [
    ['preview', '/api/officeKit/render'],
    ['upload', '/api/session/uploadFileBinary?name=f'],
    ['browse', '/api/session/list'],
    ['stop', '/api/session/cancel'],
    ['select', '/api/session/selectModel'],
    ['approval', '/api/$events/result'],
  ] as const
  await Promise.all(ops.map(([id, path]) => {
    const frame = { kind: 'data', bytes: new Uint8Array(256), last: true, id } as const
    return queue.send(frame, priorityOf(frame, httpTraffic(path)))
  }))
  expect(sent).toEqual(['stop', 'select', 'approval', 'browse', 'preview', 'upload'])
  expect(priorityOf(file('large-mux'), 'interactive')).toBe('bulk')
})

it('keeps an open behind an earlier cancel even when the cancel is waiting on its own data', async () => {
  const sent: string[] = []
  const queue = new LinkWriteQueue(async frame => { sent.push(frame.kind) }, vi.fn())
  await Promise.all([
    queue.send(file('a'), 'bulk'),
    queue.send({ kind: 'cancel', id: 'a' }, 'interactive'),
    queue.send({ kind: 'http.open', id: 'b', path: '/api/session/prompt', wide: true, method: 'POST', headers: {} }, 'interactive'),
  ])
  expect(sent).toEqual(['data', 'cancel', 'http.open'])
})
