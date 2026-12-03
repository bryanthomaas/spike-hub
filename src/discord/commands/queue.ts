import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../domain/errors.js';
import {
  cancelMatch,
  createQueue,
  getActiveMatchInChannel,
  setMatchMessageId,
  substitutePlayer,
} from '../../services/queueService.js';
import { cleanupMatchVoiceChannels } from '../../services/voiceService.js';
import { buildMatchMessagePayload } from '../embeds/matchEmbeds.js';
import type { SlashCommand } from './types.js';

export const queueCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Manage 10-man Valorant in-house queues')
    .addSubcommand((sub) =>
      sub.setName('create').setDescription('Open a new 10-man in-house queue in this channel'),
    )
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Show the active queue or live match in this channel'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('sub')
        .setDescription('Swap a substitute/ringer into the active lobby or match (Mod or Captain)')
        .addUserOption((opt) =>
          opt.setName('out').setDescription('Player leaving the match').setRequired(true),
        )
        .addUserOption((opt) =>
          opt.setName('in').setDescription('Substitute player taking their spot').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('cancel').setDescription('Cancel the active queue or match (Mod/Admin only)'),
    ),

  async execute(interaction, ctx) {
    if (!interaction.guildId || !interaction.guild) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      const match = await createQueue(
        interaction.guildId,
        interaction.channelId,
        interaction.user.id,
      );
      const payload = buildMatchMessagePayload(match);
      const reply = await interaction.reply({ ...payload, withResponse: true });
      const msgId = reply.resource?.message?.id;
      if (msgId) {
        await setMatchMessageId(match.id, msgId);
      }
      return;
    }

    if (sub === 'status') {
      const active = await getActiveMatchInChannel(interaction.guildId, interaction.channelId);
      if (!active) {
        throw new NotFoundError('No active queue or match in this channel. Use `/queue create` to start one.');
      }
      await interaction.reply(buildMatchMessagePayload(active));
      return;
    }

    if (sub === 'sub') {
      const outUser = interaction.options.getUser('out', true);
      const inUser = interaction.options.getUser('in', true);

      const active = await getActiveMatchInChannel(interaction.guildId, interaction.channelId);
      if (!active) {
        throw new NotFoundError('There is no active queue or match in this channel.');
      }

      const isMod = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false;
      const isCaptain = active.participants.some(
        (p) => p.player.discordId === interaction.user.id && p.isCaptain,
      );
      if (!isMod && !isCaptain) {
        throw new ForbiddenError('Only moderators or a team captain can substitute players.');
      }

      const updated = await substitutePlayer(
        interaction.guildId,
        interaction.channelId,
        outUser.id,
        inUser.id,
      );
      const payload = buildMatchMessagePayload(updated);
      if (updated.messageId && interaction.channel?.isTextBased()) {
        try {
          const original = await interaction.channel.messages.fetch(updated.messageId);
          await original.edit(payload);
        } catch {
          // Original message may have been deleted
        }
      }

      await interaction.reply({
        content: `Substituted <@${outUser.id}> out for <@${inUser.id}>.`,
        ...payload,
      });
      return;
    }

    if (sub === 'cancel') {
      const isMod = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false;
      if (!isMod) {
        throw new ForbiddenError('Only moderators with Manage Channels permission can cancel a match.');
      }

      const active = await getActiveMatchInChannel(interaction.guildId, interaction.channelId);
      if (!active) {
        throw new NotFoundError('There is no active queue or match in this channel to cancel.');
      }

      ctx.watchdog.clear(active.id);
      const cancelled = await cancelMatch(active.id);
      await cleanupMatchVoiceChannels(interaction.guild, [
        cancelled.teamAVoiceChannelId,
        cancelled.teamBVoiceChannelId,
      ]);

      const payload = buildMatchMessagePayload(cancelled);
      if (cancelled.messageId && interaction.channel?.isTextBased()) {
        try {
          const original = await interaction.channel.messages.fetch(cancelled.messageId);
          await original.edit(payload);
        } catch {
          // Original message may have been deleted
        }
      }

      await interaction.reply(payload);
      return;
    }

    await interaction.reply({
      content: 'Unknown queue subcommand.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
