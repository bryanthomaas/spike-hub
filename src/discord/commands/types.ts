import type {
  ChatInputCommandInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import type { HenrikApiClient } from '../../services/henrikApi.js';
import type { MatchWatchdog } from '../../services/watchdogService.js';

export interface BotContext {
  readonly henrikApi: HenrikApiClient;
  readonly watchdog: MatchWatchdog;
}

export interface SlashCommand {
  readonly data: {
    readonly name: string;
    toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody;
  };
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void>;
}
