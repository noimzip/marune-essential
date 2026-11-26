import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, type Client } from 'discord.js';
import { configSchema, setConfig } from '../src/config.js';
import { startDailyScheduler, type DailyScheduler } from '../src/scheduler.js';
import { runDailyLifecycle } from '../src/services/channelManager.js';

vi.mock('../src/services/channelManager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/channelManager.js')>(),
  runDailyLifecycle: vi.fn().mockResolvedValue(null),
}));

const guildId = 'scheduler-misc';
const categoryId = 'category';

function makeClient(): Client {
  const guild = {
    id: guildId,
    members: { me: { id: 'bot', permissions: { has: () => true } } },
    channels: {
      fetch: vi.fn().mockResolvedValue(new Map([[categoryId, { type: ChannelType.GuildCategory, permissionsFor: () => ({ has: () => true }) }]])),
      create: vi.fn().mockResolvedValue({ send: vi.fn().mockResolvedValue({}) }),
    },
  };
  return {
    guilds: { fetch: vi.fn().mockResolvedValue(guild) },
  } as unknown as Client;
}

function lifeCycleResult(overrides: Record<string, unknown> = {}) {
  return {
    created: true,
    createdChannel: { send: vi.fn().mockResolvedValue({}) },
    todayChannel: { send: vi.fn().mockResolvedValue({}) },
    createdChannelName: '使い捨て会話_02月09日',
    confirmSentChannels: [],
    deletedChannels: [],
    skippedChannels: [],
    errors: [],
    ...overrides,
  };
}

let scheduler: DailyScheduler | undefined;

beforeEach(() => {
  setConfig(configSchema.parse({ DISCORD_TOKEN: 'test', GUILD_ID: guildId, CATEGORY_ID: categoryId }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-02-09T00:00:00+09:00'));
  vi.mocked(runDailyLifecycle).mockResolvedValue(lifeCycleResult() as any);
});

afterEach(() => {
  scheduler?.stop();
  scheduler = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('scheduler controls', () => {
  it('reports the next JST midnight and clears it after stop', () => {
    const client = makeClient();
    scheduler = startDailyScheduler(client);

    const nextRun = scheduler.nextRun()!;
    expect(nextRun).toBeInstanceOf(Date);
    expect(nextRun.toISOString()).toBe('2026-02-09T15:00:00.000Z'); // 2026-02-10 00:00 JST

    scheduler.stop();
    expect(scheduler.nextRun()).toBeNull();
  });

  it('does not run the midnight batch after stop even if midnight arrives late', async () => {
    const client = makeClient();
    scheduler = startDailyScheduler(client);
    // Let the initial same-day recovery settle.
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(runDailyLifecycle).mockClear();

    scheduler.stop();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

    expect(runDailyLifecycle).not.toHaveBeenCalled();
  });
});
