import { vi } from 'vitest';
import { PermissionFlagsBits, type ChatInputCommandInteraction } from 'discord.js';
import { configSchema, setConfig, type Config } from '../src/config.js';

export const baseEnvironment = {
  DISCORD_TOKEN: 'test',
  GUILD_ID: 'guild',
  CATEGORY_ID: 'category',
};

/** Inject a valid config into the lazy config cache, with optional overrides. */
export function configure(overrides: Record<string, string> = {}): Config {
  const config = configSchema.parse({ ...baseEnvironment, ...overrides });
  setConfig(config);
  return config;
}

export interface ChatInteractionOptions {
  id?: string;
  commandName: string;
  guildId?: string;
  userId?: string;
  createdTimestamp?: number;
  canManage?: boolean;
  client?: object;
  options?: object;
}

/** Minimal chat-input command interaction mock with standard reply methods. */
export function makeChatInteraction({
  id = 'interaction-1',
  commandName,
  guildId = 'guild',
  userId = 'user',
  createdTimestamp = Date.now(),
  canManage = false,
  client = {},
  options = {},
}: ChatInteractionOptions): ChatInputCommandInteraction {
  return {
    id,
    guildId,
    user: { id: userId },
    createdTimestamp,
    commandName,
    client,
    isChatInputCommand: () => true,
    isButton: () => false,
    memberPermissions: {
      has: (permission: bigint) => canManage && permission === PermissionFlagsBits.ManageChannels,
    },
    options,
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatInputCommandInteraction;
}
