import { z } from 'zod';

/**
 * Hosts of the browsers' push services (Chrome/Android/Samsung, Firefox, Safari/iOS, Edge).
 * The server POSTs to a subscription's endpoint, so any other address is refused: otherwise a
 * signed-in user could make the server call internal addresses.
 */
export const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export function isPushServiceEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === 'https:' &&
      !url.port &&
      PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
    );
  } catch {
    return false;
  }
}

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().max(2048).refine(isPushServiceEndpoint, {
    message: 'Push endpoints must be https addresses of a browser push service',
  }),
  expirationTime: z.number().nullish(),
  keys: z.object({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(64),
  }),
  deviceLabel: z.string().trim().max(80).optional(),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const NOTIFICATION_EVENT_TYPES = ['delivered', 'clicked', 'action'] as const;
export const NOTIFICATION_ACTIONS = ['snooze', 'complete', 'skip', 'dismiss'] as const;
export type NotificationAction = (typeof NOTIFICATION_ACTIONS)[number];

export const notificationEventSchema = z.object({
  type: z.enum(NOTIFICATION_EVENT_TYPES),
  action: z.enum(NOTIFICATION_ACTIONS).optional(),
  snoozeMinutes: z.number().int().min(1).max(240).optional(),
  /** Signed token from the push payload; lets the service worker report without a session. */
  token: z.string().max(512).optional(),
});
export type NotificationEventInput = z.infer<typeof notificationEventSchema>;

export const snoozeSchema = z.object({
  minutes: z.number().int().min(1).max(240),
});

/** Payload carried in `notification.data` of every push this app sends. */
export interface PushPayloadData {
  notificationId: string;
  kind: string;
  url: string;
  token: string;
  activityId?: string | null;
  occurrenceDate?: string | null;
}
