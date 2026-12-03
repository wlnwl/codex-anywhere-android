export const agentProviders = {
  dot: { label: 'ChatGPT Dot · dots-bridge', baseUrl: '', aliases: ['dot', 'dots-bridge'] },
  'botark-muse': { label: 'Meta Muse · BotArk', baseUrl: '', aliases: ['muse', 'meta-muse'] },
  'botark-dot': { label: 'ChatGPT Dot · BotArk', baseUrl: '', aliases: ['dot', 'chatgpt-dot'] },
  'botark-cue': { label: 'Cue · BotArk', baseUrl: '', aliases: ['cue'] },
  anthropic: { label: 'Claude · Anthropic', baseUrl: 'https://api.anthropic.com/v1', aliases: ['claude', 'anthropic'] },
  amd: { label: 'AMD Radeon Cloud', baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', aliases: ['amd', 'radeon'] },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', aliases: ['deepseek'] },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', aliases: ['gemini'] },
  longcat: { label: 'LongCat', baseUrl: 'https://api.longcat.chat/openai/v1', aliases: ['longcat'] },
  qwen: { label: 'Alibaba Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', aliases: ['qwen', 'dashscope'] },
  'openai-compatible': { label: 'OpenAI Compatible', baseUrl: 'https://api.openai.com/v1', aliases: ['openai-compatible'] },
} as const;

export type AgentProvider = keyof typeof agentProviders;

export const botArkProviders = { 'meta-muse': 'botark-muse', dot: 'botark-dot', cue: 'botark-cue' } as const;
export type BotArkPlatform = keyof typeof botArkProviders;
type BotArkProvider = typeof botArkProviders[BotArkPlatform];

export function isBotArkPlatform(value: unknown): value is BotArkPlatform {
  return typeof value === 'string' && Object.hasOwn(botArkProviders, value);
}

export function botArkPlatform(provider: BotArkProvider): BotArkPlatform {
  switch (provider) {
    case 'botark-dot': return 'dot';
    case 'botark-muse': return 'meta-muse';
    case 'botark-cue': return 'cue';
  }
}

export function isBotArkProvider(value: unknown): value is BotArkProvider {
  return value === 'botark-muse' || value === 'botark-dot' || value === 'botark-cue';
}

export function isAgentProvider(value: unknown): value is AgentProvider {
  return typeof value === 'string' && Object.hasOwn(agentProviders, value);
}
