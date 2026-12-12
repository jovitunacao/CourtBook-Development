// ==============================================================================
// LockaCourt — Persistent Notifications Service (Admin, Club Officer & Player)
// ==============================================================================

import { supabase } from './supabaseClient';
import type { DbNotificationRecord, NotificationAudience } from '../types/ecosystem';

export const NOTIFICATIONS_UPDATED_EVENT = 'lockacourt:db-notifications-updated';

export interface MyNotificationsSnapshot {
  notifications: DbNotificationRecord[];
  unreadCount: number;
  pendingClubRequestsCount: number;
  error: string | null;
}

export async function fetchMyNotifications(
  audience?: NotificationAudience | null,
  limit: number = 50
): Promise<MyNotificationsSnapshot> {
  if (!supabase) {
    return {
      notifications: [],
      unreadCount: 0,
      pendingClubRequestsCount: 0,
      error: null,
    };
  }

  const { data, error } = await supabase.rpc('get_my_notifications', {
    p_audience: audience ?? null,
    p_limit: limit,
  });

  if (error || !data) {
    return {
      notifications: [],
      unreadCount: 0,
      pendingClubRequestsCount: 0,
      error: error?.message || null,
    };
  }

  return {
    notifications: Array.isArray(data.notifications)
      ? (data.notifications as DbNotificationRecord[])
      : [],
    unreadCount: Number(data.unread_count || 0),
    pendingClubRequestsCount: Number(data.pending_club_requests_count || 0),
    error: null,
  };
}

export async function markDbNotificationRead(
  notificationId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('mark_notification_read', {
    p_notification_id: notificationId,
  });
  if (!error && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
  }
  return { success: !error, error: error?.message || null };
}

export async function markAllDbNotificationsRead(
  audience?: NotificationAudience | null
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('mark_all_notifications_read', {
    p_audience: audience ?? null,
  });
  if (!error && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
  }
  return { success: !error, error: error?.message || null };
}

export function subscribeToUserNotifications(
  userId: string,
  onChange: () => void
): () => void {
  const client = supabase;
  if (!client || !userId) return () => {};
  const channel = client
    .channel(`notifications:${userId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `recipient_user_id=eq.${userId}`,
      },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    void client.removeChannel(channel);
  };
}
