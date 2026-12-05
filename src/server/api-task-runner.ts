import { publicError } from '../shared/protocol.js';
import type { AgentChannels } from './agent-channels.js';
import { botArkTurnTimeout } from './botark-native.js';
import type { CollaborationBoard } from './collaboration-board.js';

/** API workers use the same durable claims and dependency checks as signed connectors. */
export class ApiTaskRunner {
  private active = new Map<string, Promise<void>>();
  private shutdown = new AbortController();

  constructor(private board: CollaborationBoard, private channels: AgentChannels, private changed: () => void,
    private channelOccupied?: (id: string) => boolean) {}

  busy(id: string) { return this.active.has(id); }

  wake() {
    if (this.shutdown.signal.aborted) return;
    for (const channel of this.channels.list()) {
      if (this.active.size >= 4) break;
      if (!channel.enabled || this.active.has(channel.id) || this.channelOccupied?.(channel.id)) continue;
      let assignment;
      try {
        const claim = this.board.claim(channel.id, channel.id, true, { webSearch: channel.webSearch === true, publicationRead: true });
        assignment = claim.assignment;
        if (claim.changed && !assignment) this.changed();
      }
      catch {
        console.error('Could not claim an API agent task. Check the relay state directory.');
        return;
      }
      if (!assignment) continue;
      this.changed();
      const id = channel.id;
      const run = async () => {
        const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(botArkTurnTimeout(channel, 5 * 60_000))]);
        let status = 'completed';
        let result: string;
        try {
          result = await this.channels.run(id, assignment, signal);
        } catch (error) {
          status = 'failed';
          result = publicError(error);
        }
        this.board.finish(id, id, { projectId: assignment.projectId, taskId: assignment.task.id,
          claimId: assignment.claimId, status, result });
        this.changed();
      };
      this.active.set(id, run().catch(() => {
        // Leave a claim that could not be persisted available for restart recovery.
        console.error('Could not persist the API agent result. Check the relay state directory.');
      }).finally(() => { this.active.delete(id); this.wake(); }));
    }
  }

  async close() {
    this.shutdown.abort();
    await Promise.all(this.active.values());
  }
}
