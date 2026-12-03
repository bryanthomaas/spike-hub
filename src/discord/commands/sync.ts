import { MatchStatus, TeamSide } from '@prisma/client';
import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { prisma } from '../../db/prisma.js';
import type { ValorantRegion } from '../../domain/constants.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../domain/errors.js';
import {
  getActiveMatchInChannel,
  getMatchById,
  syncCustomMatchResult,
} from '../../services/queueService.js';
import { cleanupMatchVoiceChannels } from '../../services/voiceService.js';
import { buildMatchMessagePayload } from '../embeds/matchEmbeds.js';
import type { SlashCommand } from './types.js';

export const syncCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('sync')
    .setDescription('Import the finished Valorant custom game score & Match MVP from HenrikDev')
    .addStringOption((opt) =>
      opt
        .setName('winner')
        .setDescription('Which in-house team won the custom match')
        .setRequired(true)
        .addChoices({ name: 'Team A', value: 'A' }, { name: 'Team B', value: 'B' }),
    )
    .addUserOption((opt) =>
      opt
        .setName('player')
        .setDescription('Linked participant whose latest custom game to fetch (defaults to you)'),
    )
    .addStringOption((opt) =>
      opt
        .setName('match_id')
        .setDescription('Specific in-house Match ID (defaults to active match in this channel)'),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId || !interaction.guild) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const winner = interaction.options.getString('winner', true) as TeamSide;
    const lookupUser = interaction.options.getUser('player') ?? interaction.user;
    const explicitMatchId = interaction.options.getString('match_id')?.trim();

    const targetMatch = explicitMatchId
      ? await getMatchById(explicitMatchId)
      : await getActiveMatchInChannel(interaction.guildId, interaction.channelId);

    if (!targetMatch || targetMatch.status !== MatchStatus.IN_PROGRESS) {
      throw new ConflictError('No in-progress match found to sync. Start a match first.');
    }

    const isParticipant = targetMatch.participants.some(
      (p) => p.player.discordId === interaction.user.id,
    );
    const isAdmin = interaction.memberPermissions?.has('ManageGuild') ?? false;
    if (!isParticipant && !isAdmin) {
      throw new ForbiddenError('Only match participants or server admins can sync a match result.');
    }

    const linkedPlayer = await prisma.player.findUnique({
      where: {
        discordId_guildId: { discordId: lookupUser.id, guildId: interaction.guildId },
      },
    });
    if (!linkedPlayer?.riotName || !linkedPlayer.riotTag || !linkedPlayer.region) {
      throw new NotFoundError(
        `<@${lookupUser.id}> does not have a linked Riot ID. Link one with \`/link\` first.`,
      );
    }

    await interaction.deferReply();

    const customMatch = await ctx.henrikApi.getLatestCustomMatch(
      linkedPlayer.region as ValorantRegion,
      linkedPlayer.riotName,
      linkedPlayer.riotTag,
    );

    const { match: settled } = await syncCustomMatchResult(targetMatch.id, winner, customMatch);
    ctx.watchdog.clear(settled.id);

    await cleanupMatchVoiceChannels(interaction.guild, [
      settled.teamAVoiceChannelId,
      settled.teamBVoiceChannelId,
    ]);

    const matchPayload = buildMatchMessagePayload(settled);
    if (settled.messageId && interaction.channel?.isTextBased()) {
      try {
        const original = await interaction.channel.messages.fetch(settled.messageId);
        await original.edit(matchPayload);
      } catch {
        // Original message may have been deleted
      }
    }

    const topPerformers = customMatch.players
      .slice(0, 5)
      .map(
        (p, idx) =>
          `${idx + 1}. \`${p.riotId}\` (${p.agent}) — **${p.acs} ACS** • ${p.kills}/${p.deaths}/${p.assists} (${p.headshotPct}% HS)`,
      )
      .join('\n');

    const syncEmbed = new EmbedBuilder()
      .setColor(0x10b981)
      .setTitle(`Custom Match Synced — ${customMatch.map} (${settled.roundScoreA}–${settled.roundScoreB})`)
      .setDescription(
        `Settled **Team ${winner}** victory and updated Elo for all 10 players.`,
      )
      .addFields(
        {
          name: 'Match MVP',
          value: `🏆 \`${customMatch.mvp.riotId}\` on **${customMatch.mvp.agent}** — **${customMatch.mvp.acs} ACS** (${customMatch.mvp.kills}/${customMatch.mvp.deaths}/${customMatch.mvp.assists})`,
          inline: true,
        },
        {
          name: 'Headshot Leader',
          value: `🎯 \`${customMatch.headshotLeader.riotId}\` — **${customMatch.headshotLeader.headshotPct}% HS**`,
          inline: true,
        },
        { name: 'Top 5 Scoreboard (by ACS)', value: topPerformers },
      )
      .setFooter({ text: `Riot Custom Match: ${customMatch.matchId}` })
      .setTimestamp(customMatch.playedAtUnix * 1000);

    await interaction.editReply({ embeds: [syncEmbed, ...matchPayload.embeds] });
  },
};
