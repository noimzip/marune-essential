import http from 'node:http';
import {
  Client,
  Events,
  GatewayIntentBits,
} from 'discord.js';
import { getConfig, type Config } from './config.js';
import { startHealthServer } from './server.js';
import { startDailyScheduler, type DailyScheduler } from './scheduler.js';
import { handleInteraction } from './handlers/interactionHandler.js';
import { getGuildCommandDefinitions } from './commands/registry.js';

export interface ShutdownDependencies {
  getCronJob: () => DailyScheduler | null;
  healthServer: Pick<http.Server, 'close'>;
  client: Pick<Client, 'destroy'>;
}

const HEALTH_SERVER_CLOSE_TIMEOUT_MS = 5_000;

function withTimeout<T>(promise: Promise<T>): Promise<T | void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, HEALTH_SERVER_CLOSE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function createShutdownHandler(
  { getCronJob, healthServer, client }: ShutdownDependencies
): (signal: string) => Promise<void> {
  let isShuttingDown = false;
  return async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[App] Received ${signal}. Initiating graceful shutdown...`);

    const cronJob = getCronJob();
    if (cronJob) {
      console.log('[App] Stopping scheduled cron job...');
      cronJob.stop();
    }

    console.log('[App] Closing health check HTTP server...');
    await withTimeout(
      new Promise<void>((resolve) => healthServer.close(() => resolve()))
    );

    try {
      console.log('[App] Destroying Discord client...');
      await client.destroy();
    } catch (err) {
      console.error('[App] Error during client destruction:', err);
    }

    console.log('[App] Shutdown completed.');
    process.exit(0);
  };
}

export async function registerGuildCommands(
  readyClient: Pick<Client, 'guilds'>,
  config: Config
): Promise<void> {
  try {
    const guild = await readyClient.guilds.fetch(config.GUILD_ID);
    if (guild) {
      const commands = getGuildCommandDefinitions(config);
      await guild.commands.set(commands);
      const commandNames = commands.map(({ name }) => `/${name}`).join(', ');
      console.log(
        `[App] Successfully registered guild commands (${commandNames}) in guild '${guild.name}' (${guild.id})`
      );
    } else {
      console.warn(`[App] Guild ${config.GUILD_ID} not found. Skipping slash command registration.`);
    }
  } catch (cmdErr) {
    console.error('[App] Failed to register guild slash commands:', cmdErr);
  }
}

async function main() {
  console.log('[App] Starting Disposable Channels Discord Bot...');

  const config = getConfig();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
    ],
  });


  let cronJob: DailyScheduler | null = null;

  // 1. Start HTTP health check server immediately for Railway / Render
  const healthServer = await startHealthServer({
    port: config.PORT,
    client,
  });

  // 2. Setup Discord event listeners
  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[App] Logged in as ${readyClient.user.tag}!`);

    // Register slash command for the target guild (immediate availability)
    await registerGuildCommands(readyClient, config);

    // Start 00:00 JST cron job
    cronJob = startDailyScheduler(readyClient);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    await handleInteraction(interaction);
  });

  client.on(Events.Error, (error) => {
    console.error('[DiscordClient] Client error:', error);
  });

  // 3. Graceful shutdown handler
  const shutdown = createShutdownHandler({
    getCronJob: () => cronJob,
    healthServer,
    client,
  });
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason, promise) => {
    console.error('[App] Unhandled Rejection at:', promise, 'reason:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[App] Uncaught Exception:', err);
    // The process is in an undefined state after an uncaught exception.
    // Exit non-zero so the platform's restart policy can recover the bot.
    process.exit(1);
  });

  // 4. Connect to Discord
  await client.login(config.DISCORD_TOKEN);
}

// Test seam: importing the entrypoint under Vitest must not start the bot.
if (!process.env.VITEST) {
  main().catch((err) => {
    console.error('[App] Fatal startup error:', err);
    process.exit(1);
  });
}
