import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  getStandardPlanForInterval,
  parseDurationMonths,
  STANDARD_RATE_EFFECTIVE_DATE
} from '@/lib/payouts';

export const dynamic = 'force-dynamic';

function monthDiff(start: Date, end: Date): number {
  const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  return months > 0 ? months : 0;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const secret = searchParams.get('secret');
  const mode = searchParams.get('mode') === 'execute' ? 'execute' : 'dry-run';

  if (secret !== 'getlands-2027-harmonize') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [returnPlans, farmOpportunities, farmHoldings] = await Promise.all([
      prisma.returnPlan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
      prisma.opportunity.findMany({ where: { category: 'farm' } }),
      prisma.holding.findMany({
        where: { opportunity: { category: 'farm' } },
        include: {
          user: { select: { firstName: true, lastName: true, email: true } },
          opportunity: { select: { id: true, title: true, duration: true } },
          payouts: { orderBy: { dueDate: 'asc' } }
        },
        orderBy: { dateAcquired: 'asc' }
      })
    ]);

    const planByInterval = new Map<number, typeof returnPlans[number]>();
    for (const p of returnPlans) {
      if (!planByInterval.has(p.intervalMonths)) {
        planByInterval.set(p.intervalMonths, p);
      }
    }

    const holdingUpdates: Array<{
      id: string;
      userName: string;
      opportunity: string;
      before: Record<string, any>;
      after: Record<string, any>;
    }> = [];

    const payoutUpdates: Array<{
      id: string;
      holdingId: string;
      userName: string;
      opportunity: string;
      dueDate: string;
      oldAmount: number;
      newAmount: number;
      ratePercent: number;
    }> = [];

    const opportunityUpdates: Array<{
      id: string;
      title: string;
      before: { projectedReturn: string | null; returnsFrequency: string | null };
      after: { projectedReturn: string; returnsFrequency: string };
    }> = [];

    for (const h of farmHoldings) {
      const userName = `${h.user.firstName} ${h.user.lastName}`.trim();
      const canonical = getStandardPlanForInterval(h.intervalMonths);
      const dbPlan = planByInterval.get(canonical.intervalMonths) || null;

      const principalPayout = h.payouts.find(p => p.type === 'PRINCIPAL_RETURN');
      const inferredMaturity =
        h.maturityDate ||
        principalPayout?.dueDate ||
        (() => {
          const d = new Date(h.dateAcquired);
          d.setMonth(d.getMonth() + parseDurationMonths(h.opportunity.duration, 6));
          return d;
        })();

      const inferredTenor =
        h.tenorMonths && h.tenorMonths > 0
          ? h.tenorMonths
          : principalPayout
            ? monthDiff(new Date(h.dateAcquired), new Date(principalPayout.dueDate)) ||
              parseDurationMonths(h.opportunity.duration, 6)
            : parseDurationMonths(h.opportunity.duration, 6);

      const targetPlanId = dbPlan?.id || h.planId || null;
      const targetPlanName = dbPlan?.name || canonical.name;
      const targetRate = canonical.ratePercent;
      const targetInterval = canonical.intervalMonths;

      const needsHoldingUpdate =
        h.planId !== targetPlanId ||
        h.planName !== targetPlanName ||
        h.ratePercent !== targetRate ||
        h.intervalMonths !== targetInterval ||
        h.tenorMonths !== inferredTenor ||
        !h.maturityDate;

      if (needsHoldingUpdate) {
        holdingUpdates.push({
          id: h.id,
          userName,
          opportunity: h.opportunity.title,
          before: {
            planId: h.planId,
            planName: h.planName,
            ratePercent: h.ratePercent,
            intervalMonths: h.intervalMonths,
            tenorMonths: h.tenorMonths,
            maturityDate: h.maturityDate ? h.maturityDate.toISOString() : null
          },
          after: {
            planId: targetPlanId,
            planName: targetPlanName,
            ratePercent: targetRate,
            intervalMonths: targetInterval,
            tenorMonths: inferredTenor,
            maturityDate: new Date(inferredMaturity).toISOString()
          }
        });
      }

      // Inspect only PENDING ROI / DIVIDEND payouts due on or after Jan 1, 2027
      for (const p of h.payouts) {
        if (
          p.status === 'PENDING' &&
          (p.type === 'ROI' || p.type === 'DIVIDEND') &&
          new Date(p.dueDate) >= STANDARD_RATE_EFFECTIVE_DATE
        ) {
          const expectedAmount = Math.round(h.totalAmount * (targetRate / 100) * 100) / 100;
          if (Math.abs(p.amount - expectedAmount) > 0.01) {
            payoutUpdates.push({
              id: p.id,
              holdingId: h.id,
              userName,
              opportunity: h.opportunity.title,
              dueDate: new Date(p.dueDate).toISOString().split('T')[0],
              oldAmount: p.amount,
              newAmount: expectedAmount,
              ratePercent: targetRate
            });
          }
        }
      }
    }

    for (const opp of farmOpportunities) {
      if (opp.projectedReturn !== '5% to 20%' || opp.returnsFrequency !== 'Monthly / Bi-Monthly / Quarterly') {
        opportunityUpdates.push({
          id: opp.id,
          title: opp.title,
          before: {
            projectedReturn: opp.projectedReturn,
            returnsFrequency: opp.returnsFrequency
          },
          after: {
            projectedReturn: '5% to 20%',
            returnsFrequency: 'Monthly / Bi-Monthly / Quarterly'
          }
        });
      }
    }

    const totalOldPendingRoi = payoutUpdates.reduce((sum, u) => sum + u.oldAmount, 0);
    const totalNewPendingRoi = payoutUpdates.reduce((sum, u) => sum + u.newAmount, 0);

    if (mode === 'execute') {
      const ops = [
        ...holdingUpdates.map(hu =>
          prisma.holding.update({
            where: { id: hu.id },
            data: {
              planId: hu.after.planId,
              planName: hu.after.planName,
              ratePercent: hu.after.ratePercent,
              intervalMonths: hu.after.intervalMonths,
              tenorMonths: hu.after.tenorMonths,
              maturityDate: new Date(hu.after.maturityDate)
            }
          })
        ),
        ...payoutUpdates.map(pu =>
          prisma.payoutSchedule.update({
            where: { id: pu.id },
            data: { amount: pu.newAmount }
          })
        ),
        ...opportunityUpdates.map(ou =>
          prisma.opportunity.update({
            where: { id: ou.id },
            data: {
              projectedReturn: ou.after.projectedReturn,
              returnsFrequency: ou.after.returnsFrequency
            }
          })
        )
      ];

      if (ops.length > 0) {
        await prisma.$transaction(ops);
      }
    }

    return NextResponse.json({
      success: true,
      mode,
      executedAt: new Date().toISOString(),
      summary: {
        holdingsAudited: farmHoldings.length,
        holdingsUpdated: holdingUpdates.length,
        payoutsUpdated: payoutUpdates.length,
        opportunitiesUpdated: opportunityUpdates.length,
        totalOldPendingRoi,
        totalNewPendingRoi,
        netSavings: totalOldPendingRoi - totalNewPendingRoi
      },
      holdingUpdates,
      payoutUpdates,
      opportunityUpdates
    });
  } catch (error: any) {
    console.error('2027 returns migration error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
