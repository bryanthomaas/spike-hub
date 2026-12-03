export const QUEUE_SIZE = 10;
export const TEAM_SIZE = 5;
export const DEFAULT_ELO = 1000;
export const ELO_K_FACTOR = 32;
export const MIN_ELO = 100;
export const MAJORITY_VOTE_THRESHOLD = 6;
export const SEASON_COMPRESSION_FACTOR = 0.5;
export const READY_CHECK_TIMEOUT_MS = 60_000;
export const VETO_TURN_TIMEOUT_MS = 30_000;

export const ACTIVE_MAP_POOL = [
  'Abyss',
  'Ascent',
  'Bind',
  'Haven',
  'Lotus',
  'Pearl',
  'Split',
] as const;

export type ValorantMap = (typeof ACTIVE_MAP_POOL)[number];

export const VALORANT_REGIONS = ['na', 'eu', 'ap', 'kr', 'latam', 'br'] as const;

export type ValorantRegion = (typeof VALORANT_REGIONS)[number];

export const CORE_VALORANT_ROLES = [
  'DUELIST',
  'INITIATOR',
  'CONTROLLER',
  'SENTINEL',
] as const;

export const VALORANT_ROLES = [...CORE_VALORANT_ROLES, 'FLEX'] as const;

export type CoreValorantRole = (typeof CORE_VALORANT_ROLES)[number];
export type ValorantRole = (typeof VALORANT_ROLES)[number];

export type TeamSide = 'A' | 'B';
export type StartingSide = 'ATTACK' | 'DEFENSE';

export interface RatedPlayer {
  readonly playerId: string;
  readonly discordId: string;
  readonly elo: number;
  readonly primaryRole?: ValorantRole;
  readonly secondaryRole?: ValorantRole | null;
}

export function formatRoleLabel(role: ValorantRole): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}

export function parseRiotId(input: string): { name: string; tag: string } | null {
  const trimmed = input.trim();
  const hashIndex = trimmed.lastIndexOf('#');
  if (hashIndex <= 0 || hashIndex === trimmed.length - 1) {
    return null;
  }
  const name = trimmed.slice(0, hashIndex).trim();
  const tag = trimmed.slice(hashIndex + 1).trim();
  if (name.length < 1 || name.length > 16 || tag.length < 2 || tag.length > 5) {
    return null;
  }
  return { name, tag };
}
