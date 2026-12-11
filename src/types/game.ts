export type GamePhase =
  | 'IDLE_STEM'
  | 'PEELING_SPIRAL'
  | 'PLUCKING_ALBEDO'
  | 'REVEAL_LOOT'
  | 'SHARE_SLICES'
  | 'INBOUND_SLICE'
  | 'INBOUND_PRANK';

export type AlbedoMode = 'timed' | 'zen';

export type SeedRarity = 'none' | 'common' | 'silver' | 'gold' | 'legendary';

export interface SeedHaul {
  common: number;
  silver: number;
  gold: number;
  legendary: number;
}

export interface SessionResult {
  sessionId: string;
  seedsCount: number;
  hasGoldenSlice: boolean;
  ticketsTotal: number;
  predictionText: string;
  slicesLeft: number;
  idealSpiral: boolean;
  perfection100: boolean;
  albedoDurationMs: number;
  isFirstOfDay?: boolean;
  seedHaul?: SeedHaul;
}

export interface UserStats {
  attemptsLeft: number;
  ticketsTotal: number;
  mandarinsPeeled: number;
  slicesShared: number;
  slicesEaten: number;
  perfectSpirals: number;
  surgeonsCount: number;
}

export interface GiftCreateResponse {
  code: string;
  deepLink: string;
  webShareLink: string;
}

export interface GiftClaimResponse {
  ok: boolean;
  status: 'claimed' | 'already_claimed' | 'self_claim_blocked' | 'not_found';
  senderBonusGranted: boolean;
  reward: string;
  stats: UserStats;
}

export interface PhaseIdleAndPeelProps {
  phase: 'IDLE_STEM' | 'PEELING_SPIRAL';
  onStemSnapped: () => void;
  onPeelComplete: (result: { idealSpiral: boolean; durationMs: number }) => void;
}

export interface PhaseAlbedoProps {
  onAlbedoComplete: (result: {
    perfection100: boolean;
    skipped: boolean;
    durationMs: number;
    mode: AlbedoMode;
  }) => void;
}

export interface PhaseRevealProps {
  result: SessionResult;
  onClaimTicket: () => void;
}

export interface PhaseShareSlicesProps {
  result: SessionResult;
  stats: UserStats;
  userName: string;
  onStatsUpdated: (stats: UserStats) => void;
  onOpenPrank: () => void;
  onPeelAnother: () => void;
}

export interface PrankOverlayProps {
  open: boolean;
  sessionId?: string;
  onClose: () => void;
  onPrankSent?: () => void;
}

export interface InboundScreensProps {
  mode: 'INBOUND_SLICE' | 'INBOUND_PRANK';
  code: string;
  onStartOwnMandarin: () => void;
  onPrankBack: () => void;
  onStatsUpdated: (stats: UserStats) => void;
}
