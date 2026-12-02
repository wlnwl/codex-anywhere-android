export const agentProviders = {
  anthropic: { label: 'Claude · Anthropic', baseUrl: 'https://api.anthropic.com/v1', aliases: ['claude', 'anthropic'] },
  amd: { label: 'AMD Radeon Cloud', baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', aliases: ['amd', 'radeon'] },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', aliases: ['deepseek'] },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', aliases: ['gemini'] },
  longcat: { label: 'LongCat', baseUrl: 'https://api.longcat.chat/openai/v1', aliases: ['longcat'] },
  qwen: { label: 'Alibaba Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', aliases: ['qwen', 'dashscope'] },
  'openai-compatible': { label: 'OpenAI Compatible', baseUrl: 'https://api.openai.com/v1', aliases: ['openai-compatible'] },
} as const;

export type AgentProvider = keyof typeof agentProviders;

export function isAgentProvider(value: unknown): value is AgentProvider {
  return typeof value === 'string' && Object.hasOwn(agentProviders, value);
}
