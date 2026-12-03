import { ChannelType, type Guild, PermissionFlagsBits } from 'discord.js';
import { prisma } from '../db/prisma.js';

export interface CreatedVoiceChannels {
  readonly teamAVoiceChannelId: string;
  readonly teamBVoiceChannelId: string;
}

export async function createMatchVoiceChannels(
  guild: Guild,
  matchId: string,
): Promise<CreatedVoiceChannels | null> {
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
  });

  if (!config?.autoVoiceEnabled || !config.voiceCategoryId) {
    return null;
  }

  const botMember = guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return null;
  }

  const shortId = matchId.slice(-4).toUpperCase();

  try {
    const [teamA, teamB] = await Promise.all([
      guild.channels.create({
        name: `Team A • #${shortId}`,
        type: ChannelType.GuildVoice,
        parent: config.voiceCategoryId,
        userLimit: 5,
        reason: `Spike Hub in-house match ${matchId}`,
      }),
      guild.channels.create({
        name: `Team B • #${shortId}`,
        type: ChannelType.GuildVoice,
        parent: config.voiceCategoryId,
        userLimit: 5,
        reason: `Spike Hub in-house match ${matchId}`,
      }),
    ]);

    return {
      teamAVoiceChannelId: teamA.id,
      teamBVoiceChannelId: teamB.id,
    };
  } catch (error) {
    console.warn(`[VoiceService] Failed to create voice channels for match ${matchId}:`, error);
    return null;
  }
}

export async function cleanupMatchVoiceChannels(
  guild: Guild,
  channelIds: readonly (string | null | undefined)[],
): Promise<void> {
  const validIds = channelIds.filter((id): id is string => Boolean(id));
  if (validIds.length === 0) return;

  await Promise.all(
    validIds.map(async (channelId) => {
      try {
        const channel = await guild.channels.fetch(channelId);
        if (channel) {
          await channel.delete('Spike Hub match ended');
        }
      } catch (error) {
        // Ignore already-deleted channels (Discord API code 10003) or permission changes
        console.warn(`[VoiceService] Could not delete voice channel ${channelId}:`, error);
      }
    }),
  );
}
