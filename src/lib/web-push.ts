import { sendNotification } from 'web-push';
import { prisma } from '@/lib/prisma';

export interface PushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  urgent?: boolean;
}

export interface DispatchPushOptions {
  targetRoles?: Array<'ADMIN' | 'SUPER_ADMIN' | 'OPERATOR'>;
  employeeIds?: string[];
  userIds?: string[];
  payload: PushNotificationPayload;
}

export function getVapidPublicKey(): string | null {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  return key && key.length > 20 ? key : null;
}

function getVapidPrivateKey(): string | null {
  const key = process.env.VAPID_PRIVATE_KEY?.trim();
  return key && key.length > 20 ? key : null;
}

function getVapidSubject(): string {
  const raw = process.env.VAPID_SUBJECT?.trim();
  if (!raw) return 'mailto:sinergipresisi.2026@gmail.com';
  if (raw.startsWith('mailto:') || raw.startsWith('https://')) return raw;
  return `mailto:${raw}`;
}

export function isWebPushConfigured(): boolean {
  return Boolean(getVapidPublicKey() && getVapidPrivateKey());
}

function getVapidDetails(): { subject: string; publicKey: string; privateKey: string } | null {
  const publicKey = getVapidPublicKey();
  const privateKey = getVapidPrivateKey();
  if (!publicKey || !privateKey) return null;

  return {
    subject: getVapidSubject(),
    publicKey,
    privateKey,
  };
}

export async function dispatchPushToUsers(
  options: DispatchPushOptions
): Promise<{ sent: number; failed: number; removed: number }> {
  try {
    const vapidDetails = getVapidDetails();
    if (!vapidDetails) {
      return { sent: 0, failed: 0, removed: 0 };
    }

    const orFilters: Array<Record<string, unknown>> = [];

    if (options.targetRoles && options.targetRoles.length > 0) {
      const normalizedRoles = new Set<string>(options.targetRoles);
      if (normalizedRoles.has('ADMIN')) {
        normalizedRoles.add('SUPER_ADMIN');
      }
      orFilters.push({
        role: { in: Array.from(normalizedRoles) },
      });
    }

    const validEmployeeIds = (options.employeeIds || []).filter((id) => Boolean(id));
    if (validEmployeeIds.length > 0) {
      orFilters.push({
        employeeId: { in: validEmployeeIds },
      });
    }

    const validUserIds = (options.userIds || []).filter((id) => Boolean(id));
    if (validUserIds.length > 0) {
      orFilters.push({
        userId: { in: validUserIds },
      });
    }

    if (orFilters.length === 0) {
      return { sent: 0, failed: 0, removed: 0 };
    }

    const subscriptions = await prisma.pushSubscription.findMany({
      where: {
        OR: orFilters,
        user: { status: 'AKTIF' },
      },
      select: {
        id: true,
        endpoint: true,
        p256dh: true,
        auth: true,
      },
    });

    if (subscriptions.length === 0) {
      return { sent: 0, failed: 0, removed: 0 };
    }

    const messageString = JSON.stringify({
      title: options.payload.title,
      body: options.payload.body,
      url: options.payload.url || '/',
      tag: options.payload.tag || 'ypti-erp-notification',
      urgent: Boolean(options.payload.urgent),
    });

    const staleIds: string[] = [];
    let sent = 0;
    let failed = 0;

    const sendAllPromise = Promise.allSettled(
      subscriptions.map(async (sub) => {
        try {
          await sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            messageString,
            {
              vapidDetails,
              TTL: options.payload.urgent ? 86400 : 21600,
              urgency: options.payload.urgent ? 'high' : 'normal',
            }
          );
          sent += 1;
        } catch (err: unknown) {
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            staleIds.push(sub.id);
          } else {
            failed += 1;
          }
        }
      })
    );

    const cleanupStaleSubscriptions = async () => {
      if (staleIds.length === 0) return;
      const toDelete = staleIds.splice(0, staleIds.length);
      await prisma.pushSubscription
        .deleteMany({
          where: { id: { in: toDelete } },
        })
        .catch(() => undefined);
    };

    const timeoutPromise = new Promise<void>((resolve) => {
      setTimeout(resolve, 4000);
    });

    await Promise.race([sendAllPromise, timeoutPromise]);
    await cleanupStaleSubscriptions();

    // Pastikan subscription 404/410 yang tiba setelah timeout 4 detik tetap dibersihkan di latar belakang
    void sendAllPromise.finally(() => {
      void cleanupStaleSubscriptions();
    });

    return { sent, failed, removed: staleIds.length };
  } catch {
    return { sent: 0, failed: 0, removed: 0 };
  }
}
