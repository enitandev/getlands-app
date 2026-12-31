import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { toCustomerSlug } from '@/lib/customerSlug';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  if (searchParams.get('secret') !== 'getlands-audit-2026') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [returnPlans, opportunities, holdings] = await Promise.all([
      prisma.returnPlan.findMany({ orderBy: { sortOrder: 'asc' } }),
      prisma.opportunity.findMany({
        select: {
          id: true,
          title: true,
          slug: true,
          category: true,
          status: true,
          slotPrice: true,
          projectedReturn: true,
          returnsFrequency: true,
          duration: true,
          acquisitionPrice: true,
          statedExitValue: true
        }
      }),
      prisma.holding.findMany({
        include: {
          user: {
            select: { id: true, firstName: true, lastName: true, email: true }
          },
          opportunity: {
            select: {
              id: true,
              title: true,
              category: true,
              projectedReturn: true,
              returnsFrequency: true,
              duration: true
            }
          },
          payouts: {
            orderBy: { dueDate: 'asc' }
          }
        },
        orderBy: { dateAcquired: 'asc' }
      })
    ]);

    const farmHoldings = holdings
      .filter(h => h.opportunity.category === 'farm')
      .map(h => ({
        id: h.id,
        userName: `${h.user.firstName} ${h.user.lastName}`.trim(),
        email: h.user.email,
        slug: toCustomerSlug(h.user),
        opportunity: h.opportunity.title,
        oppProjectedReturn: h.opportunity.projectedReturn,
        oppReturnsFrequency: h.opportunity.returnsFrequency,
        oppDuration: h.opportunity.duration,
        totalAmount: h.totalAmount,
        units: h.units,
        dateAcquired: h.dateAcquired,
        status: h.status,
        planId: h.planId,
        planName: h.planName,
        ratePercent: h.ratePercent,
        intervalMonths: h.intervalMonths,
        tenorMonths: h.tenorMonths,
        maturityDate: h.maturityDate,
        payouts: h.payouts.map(p => ({
          id: p.id,
          amount: p.amount,
          effectiveRatePercent: h.totalAmount > 0 ? Math.round((p.amount / h.totalAmount) * 10000) / 100 : 0,
          type: p.type,
          dueDate: p.dueDate,
          status: p.status,
          paidAt: p.paidAt
        }))
      }));

    const nonFarmPayoutHoldings = holdings
      .filter(h => h.opportunity.category !== 'farm' && h.payouts.length > 0)
      .map(h => ({
        id: h.id,
        userName: `${h.user.firstName} ${h.user.lastName}`.trim(),
        category: h.opportunity.category,
        opportunity: h.opportunity.title,
        totalAmount: h.totalAmount,
        payoutsCount: h.payouts.length
      }));

    return NextResponse.json({
      success: true,
      serverNow: new Date().toISOString(),
      returnPlans,
      opportunities,
      farmHoldingsCount: farmHoldings.length,
      farmHoldings,
      nonFarmPayoutHoldings
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
