// Run inside the prepared, pinned BotArk checkout with vitest.
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { runNativeCue } from './cue'
import { runCueOpenApi } from '../cue/cueOpenApi'
import { encodeSocketIoEvent, parseSocketIoPacket, sendCueNativeMessage, stopCueChatSocket } from '../cue/cueChatSocket'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../cue/cueAuth', () => ({
  CUE_CONNECT_BASE: 'http://127.0.0.1',
  CUE_ORIGIN: 'http://127.0.0.1',
  getCueCredentialRevision: () => 1,
  loadCueTokens: async () => ({ accountId: 'fixture', accessToken: 'fixture', deviceId: 'fixture' }),
  cueFetcherForAccount: () => request,
}))
vi.mock('../cue/cueDeviceId', () => ({ getOrCreateCueDeviceId: () => 'fixture' }))
vi.mock('../muse/accountProxy', () => ({ createProxyAgent: async () => undefined }))
vi.mock('../cue/cueWatchManager', () => ({ emitCueWatchEvent: () => undefined }))

const turn = { accountId: 'fixture', cueAgentId: 'agent', botId: 'bot', sessionId: 'task',
  text: 'Same prompt', requestId: 'fixture', signal: new AbortController().signal }
const ok = (data: unknown) => ({ ok: true as const, data })
afterEach(() => request.mockReset())

it.each([false, true])('isolates the socket reply at its own user echo (interrupt=%s)', async interrupt => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>(resolve => server.once('listening', resolve))
  server.on('connection', ws => {
    const emit = (event: object) => ws.send(encodeSocketIoEvent('message', { type: 'event', sessionId: 'task', event }))
    ws.send('0{}')
    ws.on('message', frame => {
      const packet = parseSocketIoPacket(frame.toString())
      if (packet.kind === 'connect') ws.send('40{}')
      if (packet.kind !== 'event') return
      const outgoing = packet.payload as { type: string; content: string; id: string }
      if (outgoing.type !== 'user_message') return
      expect(outgoing.content).toBe(turn.text)
      emit({ type: 'chat', id: 'prior-reply', sender: 'assistant', content: 'Wrong earlier answer' })
      emit({ type: 'statusUpdate', agentStatus: 'completed' })
      emit({ type: 'chat', id: outgoing.id, sender: 'user' })
      if (interrupt) emit({ type: 'chat', id: 'other-client-turn', sender: 'user' })
      emit({ type: 'chat', id: 'current-reply', sender: 'assistant', content: 'Current answer' })
      emit({ type: 'statusUpdate', agentStatus: 'completed' })
    })
  })
  try {
    const wsBaseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const result = runNativeCue(async req => {
      if (req.op === 'listAgents') return ok([{ id: 'agent', sessionId: 'task' }])
      if (req.op !== 'sendMessage') throw new Error('Unexpected poll for a socket turn')
      return ok(await sendCueNativeMessage({ ...req, wsBaseUrl, timeoutMs: 2000 }))
    }, () => undefined, turn, () => true)
    if (interrupt) await expect(result).rejects.toThrow('Cue received another user turn')
    else await expect(result).resolves.toBe('Current answer')
  } finally {
    stopCueChatSocket('*')
    for (const client of server.clients) client.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

it.each([false, true])('OpenAPI uses this call’s user event and requires actual assistant text (waiting=%s)', async waiting => {
  let posted = ''
  request.mockImplementation(async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith('agent.list')) return Response.json({ ok: true, data: [{ id: 'agent', task_id: 'task' }] })
    if (url.pathname.endsWith('task.sendMessage')) {
      posted = JSON.parse(String(init.body)).message.content
      return Response.json({ ok: true, task_id: 'task' })
    }
    expect(url.pathname).toMatch(/task\.listMessages$/)
    if (url.searchParams.get('order') === 'desc') return Response.json({ ok: true, messages: [] })
    const user = (id: string, content: string) => ({ id, type: 'user_message', user_message: { content } })
    const assistant = (id: string, content: string) => ({ id, type: 'assistant_message', assistant_message: { content } })
    return Response.json({ ok: true, messages: [
      user('other-client', turn.text), assistant('old', 'Wrong reply'),
      user('our-event', posted), ...(waiting ? [] : [assistant('latest', 'Our reply')]),
      { id: 'end', type: 'status_update', status_update: { agent_status: waiting ? 'waiting' : 'stopped' } },
    ] })
  })
  const result = runNativeCue(req => runCueOpenApi(req, 'fixture', {
    requestId: 'requestId' in req ? req.requestId : undefined,
  }), () => undefined, turn, () => true)
  if (waiting) await expect(result).rejects.toThrow('botark_cue_no_reply')
  else await expect(result).resolves.toBe('Our reply')
  expect(posted).toContain(turn.text)
  expect(posted).not.toBe(turn.text)
})
