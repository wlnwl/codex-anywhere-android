import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

interface CueTarget {
  accountId: string
  agentId: string
  sessionId: string
  conversationId: string
  requestId: string
}

export type NativeCueRequest =
  | { op: 'listAgents'; accountId: string }
  | (CueTarget & { op: 'sendMessage'; text: string })
  | (CueTarget & { op: 'watchUntilReply'; expectedUserText: string; afterMessageId?: string })

type CueRpc = (request: NativeCueRequest) => Promise<
  { ok: true; data: unknown } | { ok: false; status: number }
>

interface CueTurn {
  accountId: string
  botId: string
  cueAgentId?: string
  sessionId?: string
  text: string
  requestId: string
  signal: AbortSignal
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function rpcData(result: Awaited<ReturnType<CueRpc>>): unknown {
  if (result.ok) return result.data
  if (result.status === 401 || result.status === 403) throw new Error('botark_native_login_required')
  if (result.status === 404 || result.status === 409) throw new Error('botark_native_account_changed')
  if (result.status === 499) throw new Error('botark_native_turn_aborted')
  throw new Error('botark_native_turn_failed')
}

function assistantText(reply: unknown, expectedId?: string): string {
  const { id, text } = object(reply)
  if (!string(id) || (expectedId !== undefined && id !== expectedId) || !string(text)) {
    throw new Error('botark_cue_no_reply')
  }
  return text
}

export async function runNativeCue(
  rpc: CueRpc,
  cancel: (turn: Pick<CueTarget, 'accountId' | 'sessionId' | 'requestId'>) => void,
  turn: CueTurn,
  selectionCurrent: (resolvedSession: string) => boolean,
): Promise<string> {
  const { signal, accountId, cueAgentId } = turn
  signal.throwIfAborted()
  if (!cueAgentId) throw new Error('botark_native_account_changed')
  const roster = rpcData(await rpc({ op: 'listAgents', accountId }))
  const agents = Array.isArray(roster) ? roster.map(object).filter(row => row.id === cueAgentId) : []
  const agent = agents.length === 1 ? agents[0] : undefined
  const sessionId = agent?.sessionId ?? agent?.taskId
  if (!string(sessionId) || (turn.sessionId && turn.sessionId !== sessionId)) {
    throw new Error('botark_native_account_changed')
  }
  const checkSelection = () => {
    signal.throwIfAborted()
    if (!selectionCurrent(sessionId)) throw new Error('botark_native_account_changed')
  }
  checkSelection()
  const target = { accountId, agentId: cueAgentId, sessionId, conversationId: turn.botId, requestId: 'anywhere-cue:' + turn.requestId }
  // The socket binds its reply to a request. OpenAPI matches the posted text after a history cursor.
  // A distinct marker also separates simultaneous identical prompts sent from another Cue client.
  const openApi = !agent?.sessionId && string(agent?.taskId)
  const text = openApi ? turn.text + '\n\n[AI Anywhere ' + randomUUID() + ']' : turn.text
  const abort = () => cancel({ accountId, sessionId, requestId: target.requestId })
  signal.addEventListener('abort', abort, { once: true })
  try {
    const sent = object(rpcData(await rpc({ ...target, op: 'sendMessage', text })))
    checkSelection()
    if (sent.sessionId !== sessionId) throw new Error('botark_native_account_changed')
    if (!openApi) {
      if (!string(sent.messageId)) throw new Error('botark_cue_no_reply')
      return assistantText(sent.reply, sent.messageId)
    }
    const afterMessageId = sent.afterMessageId
    if (sent.awaitReply !== true || (!string(afterMessageId) && sent.emptyBeforeSend !== true)) {
      throw new Error('botark_cue_no_reply')
    }
    const watch = { ...target, op: 'watchUntilReply' as const, expectedUserText: text,
      ...(string(afterMessageId) ? { afterMessageId } : {}) }
    for (;;) {
      const result = object(rpcData(await rpc(watch)))
      checkSelection()
      if (result.sessionId !== undefined && result.sessionId !== sessionId) throw new Error('botark_native_account_changed')
      if (result.done === true) return assistantText(result.reply)
      if (result.done !== false) throw new Error('botark_cue_no_reply')
      await delay(2000, undefined, { signal })
      checkSelection()
    }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
