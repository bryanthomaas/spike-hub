import { describe, expect, it, vi } from 'vitest';
import { ExternalApiError, NotFoundError } from '../../src/domain/errors.js';
import { HenrikApiClient } from '../../src/services/henrikApi.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('HenrikApiClient', () => {
  it('fetches, parses, and caches player account responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        status: 200,
        data: {
          puuid: 'puuid-123',
          region: 'na',
          account_level: 215,
          name: 'TenZ',
          tag: 'SEN',
          card: { small: 'https://example.com/card.png' },
        },
      }),
    );

    const client = new HenrikApiClient({ apiKey: 'test-key', fetchFn: fetchMock });

    const first = await client.getAccount('TenZ', 'SEN');
    const second = await client.getAccount('tenz', 'sen');

    expect(first.puuid).toBe('puuid-123');
    expect(first.accountLevel).toBe(215);
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'test-key' });
  });

  it('computes aggregated stats bundle from MMR and recent matches', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/v2/mmr/')) {
        return jsonResponse({
          status: 200,
          data: {
            current_data: {
              currenttier: 21,
              currenttierpatched: 'Ascendant 1',
              ranking_in_tier: 64,
              mmr_change_to_last_game: 19,
              elo: 1864,
            },
            highest_rank: { patched_tier: 'Immortal 1', season: 'e8a2' },
          },
        });
      }
      return jsonResponse({
        status: 200,
        data: [
          {
            metadata: {
              matchid: 'm1',
              map: 'Ascent',
              mode: 'Competitive',
              game_start: 1730000000,
              rounds_played: 20,
            },
            players: {
              all_players: [
                {
                  name: 'TenZ',
                  tag: 'SEN',
                  team: 'Red',
                  character: 'Jett',
                  stats: {
                    score: 5200,
                    kills: 24,
                    deaths: 12,
                    assists: 4,
                    headshots: 20,
                    bodyshots: 60,
                    legshots: 20,
                  },
                },
              ],
            },
            teams: {
              red: { has_won: true, rounds_won: 13, rounds_lost: 7 },
              blue: { has_won: false, rounds_won: 7, rounds_lost: 13 },
            },
          },
        ],
      });
    });

    const client = new HenrikApiClient({ apiKey: 'test-key', fetchFn: fetchMock });
    const bundle = await client.getPlayerStatsBundle('na', 'TenZ', 'SEN');

    expect(bundle.mmr.rankName).toBe('Ascendant 1');
    expect(bundle.mmr.peakRank).toBe('Immortal 1');
    expect(bundle.averageKd).toBe(2);
    expect(bundle.averageHsPct).toBe(20);
    expect(bundle.winRatePct).toBe(100);
    expect(bundle.topAgent).toBe('Jett');
    expect(bundle.recentMatches[0]?.acs).toBe(260);
  });

  it('syncs latest custom match and identifies Match MVP and Headshot Leader', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        status: 200,
        data: [
          {
            metadata: {
              matchid: 'custom-99',
              map: 'Haven',
              mode: 'Custom Game',
              game_start: 1730005000,
              rounds_played: 24,
            },
            players: {
              all_players: [
                {
                  name: 'Carry',
                  tag: 'NA1',
                  team: 'Red',
                  character: 'Raze',
                  stats: {
                    score: 7200,
                    kills: 29,
                    deaths: 14,
                    assists: 6,
                    headshots: 25,
                    bodyshots: 65,
                    legshots: 10,
                  },
                },
                {
                  name: 'Tapper',
                  tag: 'HS1',
                  team: 'Blue',
                  character: 'Cypher',
                  stats: {
                    score: 4800,
                    kills: 18,
                    deaths: 16,
                    assists: 5,
                    headshots: 45,
                    bodyshots: 45,
                    legshots: 10,
                  },
                },
              ],
            },
            teams: {
              red: { has_won: true, rounds_won: 13, rounds_lost: 11 },
              blue: { has_won: false, rounds_won: 11, rounds_lost: 13 },
            },
          },
        ],
      }),
    );

    const client = new HenrikApiClient({ apiKey: 'test-key', fetchFn: fetchMock });
    const synced = await client.getLatestCustomMatch('na', 'Carry', 'NA1');

    expect(synced.matchId).toBe('custom-99');
    expect(synced.map).toBe('Haven');
    expect(synced.roundsRed).toBe(13);
    expect(synced.roundsBlue).toBe(11);
    expect(synced.mvp.riotId).toBe('Carry#NA1');
    expect(synced.mvp.acs).toBe(300);
    expect(synced.headshotLeader.riotId).toBe('Tapper#HS1');
    expect(synced.headshotLeader.headshotPct).toBe(45);
  });

  it('throws NotFoundError when no custom match exists', async () => {
    const client = new HenrikApiClient({
      apiKey: 'k',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ status: 200, data: [] })),
    });
    await expect(client.getLatestCustomMatch('na', 'Nobody', '000')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('maps 404, 429, 401, and malformed JSON to typed domain errors', async () => {
    const client404 = new HenrikApiClient({
      apiKey: 'k',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 404)),
    });
    await expect(client404.getAccount('Ghost', '0000')).rejects.toBeInstanceOf(NotFoundError);

    const client429 = new HenrikApiClient({
      apiKey: 'k',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 429)),
    });
    await expect(client429.getAccount('Rate', 'LIM')).rejects.toMatchObject({
      statusCode: 429,
      retryable: true,
    });

    const client401 = new HenrikApiClient({
      apiKey: 'bad',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 401)),
    });
    await expect(client401.getAccount('Bad', 'KEY')).rejects.toMatchObject({
      statusCode: 401,
      retryable: false,
    });

    const clientBadSchema = new HenrikApiClient({
      apiKey: 'k',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ unexpected: true }, 200)),
    });
    await expect(clientBadSchema.getAccount('Bad', 'DATA')).rejects.toBeInstanceOf(ExternalApiError);
  });
});
