import { StartingSide, TeamSide } from '@prisma/client';
import { type ButtonInteraction, type Client, MessageFlags } from 'discord.js';
import { ValidationError } from '../../domain/errors.js';
import {
  attachVoiceChannels,
  autoBanVetoTurn,
  banMap,
  declineReady,
  expireReadyCheck,
  getLeaderboard,
  joinQueue,
  leaveQueue,
  markReady,
  type MatchWithParticipants,
  reportMatchResult,
  selectStartingSide,
} from '../../services/queueService.js';
import {
  cleanupMatchVoiceChannels,
  createMatchVoiceChannels,
} from '../../services/voiceService.js';
import type { BotContext } from '../commands/types.js';
import {
  buildLeaderboardPayload,
  buildMatchMessagePayload,
} from '../embeds/matchEmbeds.js';

async function editMatchEmbedByIds(
  client: Client,
  match: MatchWithParticipants,
  noticeText?: string,
): Promise<void> {
  try {
    const channel = await client.channels.fetch(match.channelId);
    if (!channel?.isTextBased() || !('send' in channel)) return;

    if (match.messageId) {
      try {
        const message = await channel.messages.fetch(match.messageId);
        await message.edit(buildMatchMessagePayload(match));
      } catch {
        // Original message may have been deleted
      }
    }

    if (noticeText) {
      await channel.send(noticeText);
    }
  } catch (error) {
    console.warn(`[Watchdog] Failed to refresh Discord message for match ${match.id}:`, error);
  }
}

function armVetoWatchdog(client: Client, matchId: string, ctx: BotContext): void {
  ctx.watchdog.scheduleVetoTurn(matchId, async () => {
    const result = await autoBanVetoTurn(matchId);
    if (!result.changed || !result.match || !result.bannedMap) return;

    await editMatchEmbedByIds(
      client,
      result.match,
      `⏱️ Veto turn timed out — auto-banned **${result.bannedMap}**.`,
    );

    if (!result.movedToSideSelect) {
      armVetoWatchdog(client, matchId, ctx);
    }
  });
}

export async function handleButtonInteraction(
  interaction: ButtonInteraction,
  ctx: BotContext,
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    throw new ValidationError('Buttons can only be used inside a server.');
  }

  const parts = interaction.customId.split(':');
  const [namespace, action, targetId, extra] = parts;

  if (namespace === 'queue' && targetId) {
    if (action === 'join') {
      const { match, enteredReadyCheck } = await joinQueue(
        targetId,
        interaction.guildId,
        interaction.user.id,
      );
      await interaction.update(buildMatchMessagePayload(match));

      if (enteredReadyCheck) {
        ctx.watchdog.scheduleReadyCheck(match.id, async () => {
          const expired = await expireReadyCheck(match.id);
          if (!expired.changed || !expired.match) return;
          const kickedMentions = expired.kickedDiscordIds.map((id) => `<@${id}>`).join(', ');
          await editMatchEmbedByIds(
            interaction.client,
            expired.match,
            `⏱️ Ready check timed out. Removed unready player(s): ${kickedMentions}.`,
          );
        });
      }
      return;
    }

    if (action === 'leave') {
      const updated = await leaveQueue(targetId, interaction.guildId, interaction.user.id);
      await interaction.update(buildMatchMessagePayload(updated));
      return;
    }
  }

  if (namespace === 'ready' && targetId) {
    if (action === 'accept') {
      const { match, advancedToVeto } = await markReady(targetId, interaction.user.id);
      await interaction.update(buildMatchMessagePayload(match));

      if (advancedToVeto) {
        armVetoWatchdog(interaction.client, match.id, ctx);
      }
      return;
    }

    if (action === 'decline') {
      ctx.watchdog.clear(targetId);
      const updated = await declineReady(targetId, interaction.user.id);
      await interaction.update(buildMatchMessagePayload(updated));
      return;
    }
  }

  if (namespace === 'veto' && action === 'ban' && targetId && extra) {
    const { match, movedToSideSelect } = await banMap(targetId, interaction.user.id, extra);
    await interaction.update(buildMatchMessagePayload(match));

    if (movedToSideSelect) {
      ctx.watchdog.clear(match.id);
    } else {
      armVetoWatchdog(interaction.client, match.id, ctx);
    }
    return;
  }

  if (
    namespace === 'side' &&
    action === 'pick' &&
    targetId &&
    (extra === 'ATTACK' || extra === 'DEFENSE')
  ) {
    const chosenSide = extra === 'ATTACK' ? StartingSide.ATTACK : StartingSide.DEFENSE;
    const match = await selectStartingSide(targetId, interaction.user.id, chosenSide);

    let finalMatch = match;
    const vcs = await createMatchVoiceChannels(interaction.guild, match.id);
    if (vcs) {
      finalMatch = await attachVoiceChannels(
        match.id,
        vcs.teamAVoiceChannelId,
        vcs.teamBVoiceChannelId,
      );
    }

    await interaction.update(buildMatchMessagePayload(finalMatch));
    return;
  }

  if (namespace === 'report' && action === 'win' && targetId && (extra === 'A' || extra === 'B')) {
    const winner = extra === 'A' ? TeamSide.A : TeamSide.B;
    const result = await reportMatchResult(targetId, interaction.user.id, winner, false);

    if (result.settled) {
      ctx.watchdog.clear(result.match.id);
      await cleanupMatchVoiceChannels(interaction.guild, [
        result.match.teamAVoiceChannelId,
        result.match.teamBVoiceChannelId,
      ]);
    }

    await interaction.update(buildMatchMessagePayload(result.match));
    return;
  }

  if (namespace === 'lb' && action === 'page' && targetId) {
    const pageNum = Number.parseInt(targetId, 10);
    if (!Number.isFinite(pageNum) || pageNum < 1) {
      throw new ValidationError('Invalid leaderboard page.');
    }
    const data = await getLeaderboard(interaction.guildId, pageNum);
    await interaction.update(
      buildLeaderboardPayload(
        interaction.guild.name,
        data.players,
        data.page,
        data.totalPages,
        data.totalPlayers,
        data.currentSeason,
      ),
    );
    return;
  }

  await interaction.reply({
    content: 'This button action is no longer recognized.',
    flags: MessageFlags.Ephemeral,
  });
}
