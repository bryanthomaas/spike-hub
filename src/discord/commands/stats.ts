import { SlashCommandBuilder } from 'discord.js';
import { prisma } from '../../db/prisma.js';
import type { ValorantRegion } from '../../domain/constants.js';
import { NotFoundError, ValidationError } from '../../domain/errors.js';
import { buildLatestMatchEmbed, buildStatsEmbed } from '../embeds/matchEmbeds.js';
import type { SlashCommand } from './types.js';

async function resolveLinkedRiotAccount(guildId: string, targetDiscordId: string, isSelf: boolean) {
  const player = await prisma.player.findUnique({
    where: { discordId_guildId: { discordId: targetDiscordId, guildId } },
  });

  if (!player?.riotName || !player.riotTag || !player.region) {
    throw new NotFoundError(
      isSelf
        ? 'You have not linked a Riot ID yet. Run `/link` first!'
        : `<@${targetDiscordId}> has not linked a Riot ID in this server.`,
    );
  }

  return {
    name: player.riotName,
    tag: player.riotTag,
    region: player.region as ValorantRegion,
  };
}

export const statsCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('stats')
    .setDescription('View Valorant competitive rank, RR, and recent match stats')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Server member to look up (defaults to you)'),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const target = interaction.options.getUser('user') ?? interaction.user;
    await interaction.deferReply();

    const linked = await resolveLinkedRiotAccount(
      interaction.guildId,
      target.id,
      target.id === interaction.user.id,
    );
    const bundle = await ctx.henrikApi.getPlayerStatsBundle(
      linked.region,
      linked.name,
      linked.tag,
    );

    const embed = buildStatsEmbed(
      `${linked.name}#${linked.tag}`,
      linked.region,
      bundle,
    );
    await interaction.editReply({ embeds: [embed] });
  },
};

export const matchCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('match')
    .setDescription('View the latest Valorant match summary for a player')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Server member to look up (defaults to you)'),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const target = interaction.options.getUser('user') ?? interaction.user;
    await interaction.deferReply();

    const linked = await resolveLinkedRiotAccount(
      interaction.guildId,
      target.id,
      target.id === interaction.user.id,
    );
    const matches = await ctx.henrikApi.getRecentMatches(
      linked.region,
      linked.name,
      linked.tag,
      1,
      'all',
    );
    const latest = matches[0];
    if (!latest) {
      throw new NotFoundError(`No recent matches found for **${linked.name}#${linked.tag}**.`);
    }

    const embed = buildLatestMatchEmbed(`${linked.name}#${linked.tag}`, latest);
    await interaction.editReply({ embeds: [embed] });
  },
};
