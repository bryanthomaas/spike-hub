import { TeamSide } from '@prisma/client';
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ForbiddenError, ValidationError } from '../../domain/errors.js';
import {
  reportMatchResult,
  updateGuildVoiceConfig,
} from '../../services/queueService.js';
import { cleanupMatchVoiceChannels } from '../../services/voiceService.js';
import { buildMatchMessagePayload } from '../embeds/matchEmbeds.js';
import type { SlashCommand } from './types.js';

export const reportCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Admin override to settle an in-progress match result')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt.setName('match_id').setDescription('Match ID from the match embed footer').setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName('winner')
        .setDescription('Winning team')
        .setRequired(true)
        .addChoices({ name: 'Team A', value: 'A' }, { name: 'Team B', value: 'B' }),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId || !interaction.guild) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
    if (!isAdmin) {
      throw new ForbiddenError('Only administrators with Manage Server permission can override match results.');
    }

    const matchId = interaction.options.getString('match_id', true).trim();
    const winner = interaction.options.getString('winner', true) as TeamSide;

    const result = await reportMatchResult(matchId, interaction.user.id, winner, true);
    if (result.settled) {
      ctx.watchdog.clear(result.match.id);
      await cleanupMatchVoiceChannels(interaction.guild, [
        result.match.teamAVoiceChannelId,
        result.match.teamBVoiceChannelId,
      ]);
    }

    const payload = buildMatchMessagePayload(result.match);
    if (result.match.messageId && interaction.channel?.isTextBased()) {
      try {
        const original = await interaction.channel.messages.fetch(result.match.messageId);
        await original.edit(payload);
      } catch {
        // Original message may have been deleted or lives in another channel
      }
    }

    await interaction.reply(payload);
  },
};

export const configCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configure Spike Hub settings for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('voice')
        .setDescription('Enable or disable automatic Team A / Team B voice channels')
        .addBooleanOption((opt) =>
          opt
            .setName('enabled')
            .setDescription('Whether to auto-create team voice channels when a match starts')
            .setRequired(true),
        )
        .addChannelOption((opt) =>
          opt
            .setName('category')
            .setDescription('Category channel where temporary Team A / Team B VCs will be created')
            .addChannelTypes(ChannelType.GuildCategory),
        ),
    ),

  async execute(interaction) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
    if (!isAdmin) {
      throw new ForbiddenError('Only administrators with Manage Server permission can edit bot settings.');
    }

    const sub = interaction.options.getSubcommand(true);
    if (sub === 'voice') {
      const enabled = interaction.options.getBoolean('enabled', true);
      const category = interaction.options.getChannel('category');

      if (enabled && !category) {
        throw new ValidationError('Please select a Discord Category channel when enabling auto voice channels.');
      }

      await updateGuildVoiceConfig(
        interaction.guildId,
        enabled ? (category?.id ?? null) : null,
        enabled,
      );

      await interaction.reply({
        content: enabled
          ? `Auto team voice channels **enabled** under category <#${category?.id}>.`
          : 'Auto team voice channels **disabled**.',
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
