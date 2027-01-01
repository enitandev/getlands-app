import React from 'react';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { redirect } from 'next/navigation';
import ClientAdminMessages from './ClientAdminMessages';

export const dynamic = 'force-dynamic';

interface AdminMessagesPageProps {
  searchParams: Promise<{ convId?: string }>;
}

export default async function AdminMessagesPage({ searchParams }: AdminMessagesPageProps) {
  const session = await getSession();
  if (!session?.userId) redirect('/login');

  const admin = await prisma.user.findUnique({ where: { id: session.userId as string } });
  if (!admin || admin.role !== 'admin') redirect('/dashboard');

  const { convId } = await searchParams;

  const [conversations, agents, allUsers] = await Promise.all([
    prisma.conversation.findMany({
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
    }),
    prisma.user.findMany({
      where: { role: 'sales' },
      select: { id: true, firstName: true, lastName: true }
    }),
    prisma.user.findMany({
      where: { role: { in: ['customer', 'sales'] } },
      select: { id: true, firstName: true, lastName: true, email: true, role: true },
      orderBy: { firstName: 'asc' }
    })
  ]);

  return (
    <div className="h-[calc(100vh-120px)] border border-black/5 rounded-[24px] overflow-hidden shadow-sm">
      <ClientAdminMessages
        admin={JSON.parse(JSON.stringify(admin))}
        conversations={JSON.parse(JSON.stringify(conversations))}
        agents={JSON.parse(JSON.stringify(agents))}
        allUsers={JSON.parse(JSON.stringify(allUsers))}
        initialActiveChatId={convId}
      />
    </div>
  );
}
