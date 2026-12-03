// Bound to the manager returned by BotArk v0.18.0's attachMuseSessionManager.
export interface NativeMuseManager {
  rpc(accountId: string, method: 'chat.stream', params: { session_id?: string; items: { type: 'text'; text: string }[] },
    conversationId: string, sendId: string): Promise<unknown>;
  cancelChat(accountId: string, sessionId: undefined, sendId: string): Promise<{ ok: true }>;
}

export async function sendNativeMuse(
  manager: NativeMuseManager,
  turn: { accountId: string; conversationId: string; sessionId?: string; text: string; requestId: string; signal: AbortSignal },
): Promise<string> {
  const { accountId, conversationId, text, requestId, signal } = turn;
  signal.throwIfAborted();
  const cancel = () => { void manager.cancelChat(accountId, undefined, requestId); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const reply = await manager.rpc(accountId, 'chat.stream', {
      ...(turn.sessionId && { session_id: turn.sessionId }), items: [{ type: 'text', text }],
    }, conversationId, requestId);
    signal.throwIfAborted();
    if (!reply || typeof reply !== 'object' ||
        !('assistant_message_id' in reply) || typeof reply.assistant_message_id !== 'string' || !reply.assistant_message_id ||
        !('text' in reply) || typeof reply.text !== 'string' || !reply.text.trim()) {
      throw new Error('botark_muse_no_reply');
    }
    return reply.text;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
