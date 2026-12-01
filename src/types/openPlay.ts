export type OpenPlayRotationMode =
  | 'four_in_four_out'
  | 'winners_stay'
  | 'paddle_rack'
  | 'manual'
  | 'skill_matched'
  | 'king_of_the_court'
  | 'round_robin';

export type OpenPlaySkillLevel =
  | 'all_levels'
  | 'beginner'
  | 'intermediate'
  | 'advanced'
  | 'competitive';

export type OpenPlaySessionStatus =
  | 'draft'
  | 'published'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export interface OpenPlaySettings {
  facility_id: string;
  organization_id: string;
  is_enabled: boolean;
  default_rotation_mode: OpenPlayRotationMode;
  default_hold_minutes: number;
  winners_stay_consecutive_limit: number;
  updated_at?: string;
}

export interface OpenPlaySession {
  id: string;
  organization_id: string;
  facility_id: string;
  title: string;
  description: string | null;
  sport_type: string;
  skill_level: OpenPlaySkillLevel;
  rotation_mode: OpenPlayRotationMode;
  winners_stay_consecutive_limit: number | null;
  session_date: string;
  start_time: string;
  end_time: string;
  registration_opens_at: string;
  registration_closes_at: string;
  price_per_participant: number;
  currency: 'PHP';
  min_participants: number;
  max_participants: number;
  confirmed_participants_count: number;
  held_participants_count: number;
  status: OpenPlaySessionStatus;
  is_demo: boolean;
}

export function isOpenPlayBuildFlagEnabled(): boolean {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  const raw = metaEnv?.VITE_OPEN_PLAY_ENABLED ?? 'false';
  return raw.toLowerCase() === 'true';
}
