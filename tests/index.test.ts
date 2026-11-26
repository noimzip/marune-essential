import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { Client } from 'discord.js';
import type { Config } from '../src/config.js';
import { configSchema, setConfig } from '../src/config.js';
import {
  createShutdownHandler,
  registerGuildCommands,
} from '../src/index.js';
import type { DailyScheduler } from '../src/scheduler.js';

vi.mock('../src/services/channelManager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/channelManager.js')>(),
  runDailyLifecycle: vi.fn(),
}));
vi.mock('../src/services/forumManager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/forumManager.js')>(),
  runForumCleanup: vi.fn(),
}));

const environment = {
  DISCORD_TOKEN: 'test',
  GUILD_ID: 'guild-1',
  CATEGORY_ID: 'category-1',
};

function makeConfig(overrides: Record<string, string> = {}): Config {
  return configSchema.parse({ ...environment, ...overrides });
}

function readyClientWith(guild: object | null) {
  return {
    user: { tag: 'Bot#0001' },
    guilds: { fetch: vi.fn().mockResolvedValue(guild) },
  } as unknown as Client;
}

function guildMock(commandsSet = vi.fn().mockResolvedValue(undefined)) {
  return {
    id: 'guild-1',
    name: 'Test Guild',
    commands: { set: commandsSet },
  };
}

let exit: ((code?: number) => never) | undefined;
// close() mock that invokes its callback synchronously, as http.Server.close does
// once no connections are pending.
const healthClosePassThrough = ((
  callback?: (err?: Error) => void
) => { callback?.(); return undefined as unknown as http.Server; }) as http.Server['close'];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  exit = process.exit;
});

afterEach(() => {
  process.exit = exit!;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('registerGuildCommands', () => {
  it('registers the enabled guild command definitions', async () => {
    const commandsSet = vi.fn().mockResolvedValue(undefined);
    const guild = guildMock(commandsSet);
    const client = readyClientWith(guild);

    await registerGuildCommands(client, makeConfig());

    expect(commandsSet).toHaveBeenCalledOnce();
    expect(commandsSet.mock.calls[0][0].map(({ name }: { name: string }) => name)).toContain('daily-batch-run');
  });

  it('warns and skips registration when the guild is not found', async () => {
    const warn = vi.spyOn(console, 'warn');
    const client = readyClientWith(null);

    await registerGuildCommands(client, makeConfig());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Guild guild-1 not found'));
  });

  it('logs the error and keeps the bot running when registration fails', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    const commandsSet = vi.fn().mockRejectedValue(new Error('Discord API refused'));
    const client = readyClientWith(guildMock(commandsSet));

    await expect(registerGuildCommands(client, makeConfig())).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to register guild slash commands'),
      expect.any(Error)
    );
  });
});

describe('graceful shutdown', () => {
  function makeShutdown() {
    const stop = vi.fn();
    const cronJob: DailyScheduler = { nextRun: () => new Date(), stop };
    let currentJob: DailyScheduler | null = cronJob;
    const healthClose = vi.fn(healthClosePassThrough);
    const destroy = vi.fn().mockResolvedValue(undefined);
    const shutdown = createShutdownHandler({
      getCronJob: () => currentJob,
      healthServer: { close: healthClose },
      client: { destroy },
    });
    return { shutdown, stop, healthClose, destroy, setJob: (job: DailyScheduler | null) => { currentJob = job; } };
  }

  it('stops the cron job, closes the health server, destroys the client and exits 0', async () => {
    const { shutdown, stop, healthClose, destroy } = makeShutdown();
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    await shutdown('SIGTERM');

    expect(stop).toHaveBeenCalledOnce();
    expect(healthClose).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledWith(0);
  });

  it('closes the health server and still exits when destroying the client throws', async () => {
    const { shutdown, healthClose, destroy } = makeShutdown();
    destroy.mockRejectedValue(new Error('already destroyed'));
    const errorSpy = vi.spyOn(console, 'error');
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    await shutdown('SIGINT');

    expect(healthClose).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Error during client destruction'), expect.any(Error));
    expect(processExit).toHaveBeenCalledWith(0);
  });

  it('runs at most once even when two signals arrive concurrently', async () => {
    const { shutdown, healthClose, destroy } = makeShutdown();
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    await Promise.all([shutdown('SIGINT'), shutdown('SIGINT')]);

    expect(healthClose).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledOnce();
  });

  it('awaits health server close (with a timeout guard) before destroying the client', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    let closeFinished = false;
    const healthClose = vi.fn((callback?: () => void) => {
      setTimeout(() => {
        closeFinished = true;
        callback?.();
      }, 20);
      return undefined as unknown as http.Server;
    });
    const shutdown = createShutdownHandler({
      getCronJob: () => null,
      healthServer: { close: healthClose as unknown as http.Server['close'] },
      client: { destroy },
    });
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    const shutdownPromise = shutdown('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 5));

    // The client must not be destroyed until the health server has closed.
    expect(closeFinished).toBe(false);
    expect(destroy).not.toHaveBeenCalled();
    await shutdownPromise;
    expect(closeFinished).toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledWith(0);
  });

  it('does not hang when health server close never completes', async () => {
    vi.useFakeTimers();
    const destroy = vi.fn().mockResolvedValue(undefined);
    const healthClose = vi.fn();
    const shutdown = createShutdownHandler({
      getCronJob: () => null,
      healthServer: { close: healthClose as unknown as http.Server['close'] },
      client: { destroy },
    });
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    // close() never invokes its callback: the timeout guard must let the
    // shutdown sequence continue.
    const shutdownPromise = shutdown('SIGTERM');
    await vi.advanceTimersByTimeAsync(5_100);
    await shutdownPromise;

    expect(destroy).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledWith(0);
  });

  it('proceeds without a cron job when the client never became ready', async () => {
    const stop = vi.fn();
    let currentJob: DailyScheduler | null = null;
    const shutdown = createShutdownHandler({
      getCronJob: () => currentJob,
      healthServer: { close: healthClosePassThrough },
      client: { destroy: vi.fn().mockResolvedValue(undefined) },
    });
    const processExit = vi.fn(() => undefined as never);
    process.exit = processExit;

    await shutdown('SIGTERM');
    currentJob = { nextRun: () => null, stop };

    await shutdown('SIGTERM');

    expect(stop).not.toHaveBeenCalled();
    expect(processExit).toHaveBeenCalledOnce();
  });
});
