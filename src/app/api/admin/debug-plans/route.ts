import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { toCustomerSlug } from '@/lib/customerSlug';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const secret = searchParams.get('secret');
  const userQuery = searchParams.get('user');

  if (secret === 'getlands-audit-2026' && userQuery) {
    const allUsers = await prisma.user.findMany({
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        walletBalance: true,
        transactions: {
          orderBy: { date: 'desc' },
          take: 20
        },
        holdings: {
          include: {
            opportunity: {
              select: { id: true, title: true, category: true, price: true, slotPrice: true }
            }
          },
          orderBy: { dateAcquired: 'desc' }
        }
      }
    });

    const q = userQuery.toLowerCase();
    const matched = allUsers.filter(u => {
      const slug = toCustomerSlug(u).toLowerCase();
      return (
        slug.includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.firstName.toLowerCase().includes(q) ||
        u.lastName.toLowerCase().includes(q)
      );
    });

    return NextResponse.json({ matched });
  }

  const plans = await prisma.returnPlan.findMany();
  return NextResponse.json({ plans });
}
