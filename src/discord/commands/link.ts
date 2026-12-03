import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import {
  parseRiotId,
  VALORANT_REGIONS,
  type ValorantRegion,
} from '../../domain/constants.js';
import { ValidationError } from '../../domain/errors.js';
import { linkRiotAccount, unlinkRiotAccount } from '../../services/queueService.js';
import type { SlashCommand } from './types.js';

export const linkCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('link')
    .setDescription('Link your Valorant Riot ID (Name#TAG) to your Discord account')
    .addStringOption((opt) =>
      opt
        .setName('riot_id')
        .setDescription('Your Riot ID in Name#TAG format (e.g. TenZ#SEN)')
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName('region')
        .setDescription('Your Valorant shard/region')
        .setRequired(true)
        .addChoices(
          ...VALORANT_REGIONS.map((r) => ({ name: r.toUpperCase(), value: r })),
        ),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const rawRiotId = interaction.options.getString('riot_id', true);
    const region = interaction.options.getString('region', true) as ValorantRegion;
    const parsed = parseRiotId(rawRiotId);
    if (!parsed) {
      throw new ValidationError('Invalid Riot ID format. Use `Name#TAG` (e.g. `TenZ#SEN`).');
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const account = await ctx.henrikApi.getAccount(parsed.name, parsed.tag);
    let currentTier: number | undefined;
    try {
      const mmr = await ctx.henrikApi.getMmr(region, account.name, account.tag);
      currentTier = mmr.currentTier;
    } catch {
      // Unranked accounts or temporary MMR errors shouldn't block linking
      currentTier = undefined;
    }

    const player = await linkRiotAccount(
      interaction.guildId,
      interaction.user.id,
      account.name,
      account.tag,
      region,
      currentTier,
    );

    await interaction.editReply(
      `Linked **${account.name}#${account.tag}** (${region.toUpperCase()}, Level ${account.accountLevel}). Your server in-house Elo is \`${player.elo}\`.`,
    );
  },
};

export const unlinkCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('unlink')
    .setDescription('Unlink your Riot ID from this server'),

  async execute(interaction) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    await unlinkRiotAccount(interaction.guildId, interaction.user.id);
    await interaction.reply({
      content: 'Your Riot ID has been unlinked from this server.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
