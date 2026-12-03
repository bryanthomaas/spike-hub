import { configCommand, reportCommand } from './admin.js';
import { leaderboardCommand, profileCommand } from './leaderboard.js';
import { linkCommand, unlinkCommand } from './link.js';
import { queueCommand } from './queue.js';
import { rolesCommand } from './roles.js';
import { seasonCommand } from './season.js';
import { matchCommand, statsCommand } from './stats.js';
import { syncCommand } from './sync.js';
import type { SlashCommand } from './types.js';

export const commands: readonly SlashCommand[] = [
  linkCommand,
  unlinkCommand,
  rolesCommand,
  statsCommand,
  matchCommand,
  queueCommand,
  syncCommand,
  leaderboardCommand,
  profileCommand,
  seasonCommand,
  reportCommand,
  configCommand,
];

export const commandMap: ReadonlyMap<string, SlashCommand> = new Map(
  commands.map((cmd) => [cmd.data.name, cmd]),
);
