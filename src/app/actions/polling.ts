"use server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { unstable_noStore as noStore } from 'next/cache';

/**
 * Fetch messages for a single conversation with strict participant authorization.
 */
export async function getLatestMessages(conversationId: string) {
  noStore();
  const session = await getSession();
  if (!session?.userId) return null;

  try {
    const userId = session.userId as string;
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { customerId: true, agentId: true }
    });

    if (!conv) return null;

    const isAllowed =
      session.role === 'admin' ||
      conv.customerId === userId ||
      conv.agentId === userId;

    if (!isAllowed) return null;

    const messages = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' }
    });
    return messages;
  } catch (error) {
    return null;
  }
}

/**
 * Single-query live inbox refresh for Admin, Agent, or Customer portals.
 * Discovers brand-new conversations and updates unread counts across all threads
 * without N+1 polling loops.
 */
export async function getInboxSnapshot(portalType: 'admin' | 'agent' | 'customer') {
  noStore();
  const session = await getSession();
  if (!session?.userId) return null;

  try {
    const userId = session.userId as string;

    if (portalType === 'admin') {
      if (session.role !== 'admin') return null;
      return await prisma.conversation.findMany({
        include: {
          customer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
              role: true,
              avatarUrl: true
            }
          },
          agent: {
            select: { id: true, firstName: true, lastName: true, avatarUrl: true }
          },
          messages: { orderBy: { createdAt: 'asc' } }
        },
        orderBy: { updatedAt: 'desc' }
      });
    }

    if (portalType === 'agent') {
      if (session.role !== 'sales' && session.role !== 'admin') return null;
      return await prisma.conversation.findMany({
        where: {
          OR: [
            { agentId: userId },
            { customerId: userId, type: 'support' }
          ]
        },
        include: {
          customer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
              avatarUrl: true,
              createdAt: true,
              holdings: { select: { units: true } }
            }
          },
          agent: {
            select: { id: true, firstName: true, lastName: true, avatarUrl: true }
          },
          messages: { orderBy: { createdAt: 'asc' } }
        },
        orderBy: { updatedAt: 'desc' }
      });
    }

    // Customer portal
    return await prisma.conversation.findMany({
      where: { customerId: userId },
      include: {
        agent: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phoneNumber: true,
            email: true,
            avatarUrl: true
          }
        },
        messages: { orderBy: { createdAt: 'asc' } }
      },
      orderBy: { updatedAt: 'desc' }
    });
  } catch (error) {
    console.error("getInboxSnapshot error:", error);
    return null;
  }
}

export async function getPollingUnreadCount() {
  noStore();
  const { getUnreadMessageCount } = await import('@/app/actions/messages');
  return await getUnreadMessageCount();
}

export async function getLatestNotifications(userId: string, portalType: 'customer' | 'admin' | 'agent' = 'customer') {
  noStore();
  const session = await getSession();
  if (!session?.userId) return null;
  if (session.userId !== userId) return null;

  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!user) return null;

    let whereClause: any;
    if (portalType === 'admin') {
      whereClause = user.role === 'admin'
        ? { OR: [{ userId }, { userId: null }] }
        : { userId };
    } else if (portalType === 'agent') {
      whereClause = {
        userId,
        NOT: [{ linkUrl: { startsWith: '/admin' } }]
      };
    } else {
      whereClause = {
        userId,
        NOT: [
          { linkUrl: { startsWith: '/admin' } },
          { linkUrl: { startsWith: '/agent' } }
        ]
      };
    }

    const notifications = await prisma.notification.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    return notifications;
  } catch (error) {
    console.error("getLatestNotifications polling error:", error);
    return null;
  }
}
