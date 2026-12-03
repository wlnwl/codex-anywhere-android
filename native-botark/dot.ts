import { randomUUID } from 'node:crypto'

type NativeDotRequest = { accountId: string } & (
  | { op: 'authStatus' } | { op: 'listDots'; ensureDefault: true }
  | { op: 'cancelTurn'; turnId: string }
  | { op: 'sendMessage'; mode: 'dot'; botId: string; turnId: string; text: string; roomId?: string }
)
export type NativeDotRpc = (req: NativeDotRequest) => Promise<{ ok: true; data: unknown } | { ok: false; status: number }>
interface DotMessage {
  id: string; roomId: string; role: 'bot'; accountUserId: string; createdAtMs: number; text: string; turnTrigger?: string
}

export interface NativeDotTurn {
  botId: string
  accountId: string
  text: string
  requestId: string
  sessionId?: string
  signal: AbortSignal
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function botMessage(reply: unknown, roomId: string): reply is DotMessage {
  return record(reply) && reply.roomId === roomId && reply.role === 'bot' &&
    typeof reply.id === 'string' && reply.id.length > 0 && typeof reply.text === 'string' &&
    typeof reply.accountUserId === 'string' && typeof reply.createdAtMs === 'number'
}

/** Use the signed-in cloud account's selected Dot and return the replies collected by this turn. */
export async function runNativeDot(runDotRpc: NativeDotRpc, isDotAckMessage: (reply: DotMessage) => boolean, turn: NativeDotTurn): Promise<string> {
  const { accountId, botId, requestId, sessionId, signal, text } = turn
  signal.throwIfAborted()
  const auth = await runDotRpc({ op: 'authStatus', accountId })
  signal.throwIfAborted()
  if (!auth.ok) throw new Error(`dot_auth_failed_${auth.status}`)
  if (!record(auth.data) || auth.data.accountId !== accountId || auth.data.signedIn !== true) {
    throw new Error('dot_login_required')
  }
  // BotArk pins the selected profile and its canonical room together. A stale UI selection
  // must fail before dispatch because the native client may prefer its stored room.
  let roomId = typeof auth.data.roomId === 'string' ? auth.data.roomId : undefined
  if (sessionId && !roomId) {
    const init = await runDotRpc({ op: 'listDots', accountId, ensureDefault: true })
    signal.throwIfAborted()
    if (!init.ok) throw new Error(`dot_init_failed_${init.status}`)
    if (!record(init.data) || !record(init.data.target) || typeof init.data.target.roomId !== 'string') {
      throw new Error('dot_invalid_response')
    }
    roomId = init.data.target.roomId
  }
  if (sessionId && sessionId !== roomId) throw new Error('dot_room_changed')

  // Calpico associates events with the active room, without a server parent-message ID.
  // A fresh receipt distinguishes this send even when retrying the same task in that room.
  const receipt = `[AI-Anywhere:${randomUUID()}]`
  const prompt = text + '\n\nSend your complete answer in a single room message. Append this receipt on a final line by itself, outside any code block:\n' + receipt
  const cancel = () => {
    void runDotRpc({ op: 'cancelTurn', accountId, turnId: requestId }).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const response = await runDotRpc({
      op: 'sendMessage', mode: 'dot', accountId, botId, turnId: requestId, text: prompt,
      ...(roomId ? { roomId } : {})
    })
    signal.throwIfAborted()
    if (!response.ok) throw new Error(`dot_send_failed_${response.status}`)
    const data = response.data
    if (!record(data) || data.mode !== 'dot' || typeof data.roomId !== 'string' || !data.roomId || !Array.isArray(data.replies)) {
      throw new Error('dot_invalid_response')
    }
    if (roomId && roomId !== data.roomId) throw new Error('dot_room_changed')
    const sent = data.sentMessage
    if (!record(sent) || typeof sent.id !== 'string' || !sent.id || sent.role !== 'user' || sent.roomId !== data.roomId || sent.text !== prompt) {
      throw new Error('dot_send_unconfirmed')
    }
    for (const reply of data.replies.slice().reverse()) {
      if (!botMessage(reply, data.roomId) || reply.id === sent.id || reply.id === 'dot_' + sent.id) continue
      const answer = reply.text.trimEnd()
      if (answer.trimStart() === prompt.trim() || !answer.endsWith('\n' + receipt)) continue
      const content = answer.slice(0, -receipt.length - 1).replace(/\r$/, '')
      if (content.trim() && !isDotAckMessage({ ...reply, text: content })) return content
    }
    throw new Error('dot_no_confirmed_reply')
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
