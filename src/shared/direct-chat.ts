import type { botArkProviders } from './agent-providers.js';

export type DirectChannel = {
  id: string;
  name: string;
  provider: (typeof botArkProviders)[keyof typeof botArkProviders];
  botArkMode?: 'desktop' | 'cloud';
  botArkNode?: 'windows' | 'cloud';
  nodeName?: string;
};

export type DirectTurn = {
  clientMessageId: string;
  text: string;
  status: 'pending' | 'completed' | 'failed';
  createdAt: number;
  updatedAt: number;
  reply?: string;
  error?: string;
};

export type DirectHistory = { turns: DirectTurn[]; hasMore: boolean };
export const DIRECT_TEXT_LIMIT = 64_000;
