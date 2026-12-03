import http from 'node:http';
import {
  Client,
  Events,
  GatewayIntentBits,
  type Interaction,
  MessageFlags,
} from 'discord.js';
import { getEnv } from './config/env.js';
import { prisma } from './db/prisma.js';
import { commandMap } from './discord/commands/index.js';
import type { BotContext } from './discord/commands/types.js';
import { handleButtonInteraction } from './discord/interactions/buttonRouter.js';
import { DomainError } from './domain/errors.js';
import { HenrikApiClient } from './services/henrikApi.js';
import { MatchWatchdog } from './services/watchdogService.js';

function startHealthServer(client: Client, port: number): http.Server {
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      let dbOk = false;
      try {
        await prisma.$queryRaw`SELECT 1`;
        dbOk = true;
      } catch {
        dbOk = false;
      }

      const discordReady = client.isReady();
      const healthy = dbOk && discordReady;
      res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: healthy ? 'ok' : 'degraded',
          discordReady,
          databaseConnected: dbOk,
          uptimeSeconds: Math.round(process.uptime()),
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  server.listen(port, () => {
    console.log(`[Health] Listening on http://0.0.0.0:${port}/health`);
  });

  return server;
}

async function replyWithError(interaction: Interaction, error: unknown): Promise<void> {
  if (!interaction.isRepliable()) return;

  const message =
    error instanceof DomainError
      ? error.userMessage
      : 'Something went wrong while processing that action. Please try again.';

  if (!(error instanceof DomainError)) {
    console.error('[InteractionError]', error);
  }

  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
    }
  } catch (replyErr) {
    console.error('[InteractionError] Failed to send error response:', replyErr);
  }
}

async function bootstrap(): Promise<void> {
  const env = getEnv();

  const ctx: BotContext = {
    henrikApi: new HenrikApiClient({ apiKey: env.HENRIK_API_KEY }),
    watchdog: new MatchWatchdog(),
  };

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  client.once(Events.ClientReady, (readyClient) => {
    console.log(
      `[Discord] Logged in as ${readyClient.user.tag} (${readyClient.guilds.cache.size} guilds)`,
    );
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        const command = commandMap.get(interaction.commandName);
        if (!command) return;
        await command.execute(interaction, ctx);
        return;
      }

      if (interaction.isButton()) {
        await handleButtonInteraction(interaction, ctx);
      }
    } catch (error) {
      await replyWithError(interaction, error);
    }
  });

  const healthServer = startHealthServer(client, env.HEALTH_PORT);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[Shutdown] Received ${signal}, shutting down cleanly...`);
    ctx.watchdog.clearAll();
    healthServer.close();
    client.destroy();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await client.login(env.DISCORD_TOKEN);
}

bootstrap().catch((error) => {
  console.error('[Fatal] Failed to start Spike Hub:', error);
  process.exitCode = 1;
});
