import { REST, Routes } from 'discord.js';
import { getEnv } from '../config/env.js';
import { commands } from './commands/index.js';

async function main(): Promise<void> {
  const env = getEnv();
  const rest = new REST({ version: '10' }).setToken(env.DISCORD_TOKEN);
  const body = commands.map((cmd) => cmd.data.toJSON());

  if (env.DISCORD_GUILD_ID) {
    console.log(
      `Registering ${body.length} guild slash commands for guild ${env.DISCORD_GUILD_ID}...`,
    );
    await rest.put(
      Routes.applicationGuildCommands(env.DISCORD_CLIENT_ID, env.DISCORD_GUILD_ID),
      { body },
    );
    console.log('Guild slash commands registered successfully.');
  } else {
    console.log(`Registering ${body.length} global slash commands...`);
    await rest.put(Routes.applicationCommands(env.DISCORD_CLIENT_ID), { body });
    console.log('Global slash commands registered successfully.');
  }
}

main().catch((error) => {
  console.error('Failed to deploy slash commands:', error);
  process.exitCode = 1;
});
