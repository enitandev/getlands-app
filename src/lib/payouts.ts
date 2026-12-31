import { prisma } from './prisma';

/**
 * Effective date from which all commodity (farm) ROI payouts standardize to the
 * canonical ReturnPlan schedule: 5% Monthly, 12% Bi-Monthly, 20% Quarterly.
 */
export const STANDARD_RATE_EFFECTIVE_DATE = new Date('2027-01-01T00:00:00.000Z');

export interface CanonicalPlanSpec {
  name: string;
  ratePercent: number;
  intervalMonths: number;
}

export const STANDARD_PLAN_BY_INTERVAL: Record<number, CanonicalPlanSpec> = {
  1: { name: 'Monthly', ratePercent: 5, intervalMonths: 1 },
  2: { name: 'Bi-Monthly', ratePercent: 12, intervalMonths: 2 },
  3: { name: 'Quarterly', ratePercent: 20, intervalMonths: 3 }
};

export function parseDurationMonths(durationStr?: string | null, fallback = 6): number {
  if (!durationStr) return fallback;
  const match = String(durationStr).match(/(\d+)\s*(MONTH|YEAR)?/i);
  if (!match) return fallback;
  const value = parseInt(match[1], 10);
  if (isNaN(value) || value <= 0) return fallback;
  if (match[2] && match[2].toUpperCase().startsWith('YEAR')) {
    return value * 12;
  }
  return value;
}

export function getStandardPlanForInterval(intervalMonths?: number | null): CanonicalPlanSpec {
  if (intervalMonths && STANDARD_PLAN_BY_INTERVAL[intervalMonths]) {
    return STANDARD_PLAN_BY_INTERVAL[intervalMonths];
  }
  return STANDARD_PLAN_BY_INTERVAL[1];
}

/**
 * Resolves the authoritative ROI percentage for a commodity holding on a given payout due date.
 * From January 1, 2027 onward, every ROI payout strictly follows the canonical ReturnPlan rates:
 * 5% every 1 month, 12% every 2 months, or 20% every 3 months.
 */
export function resolveEffectiveRoiRate(
  holding: { ratePercent?: number | null; intervalMonths?: number | null },
  dueDate: Date
): { ratePercent: number; intervalMonths: number; planName: string } {
  const intervalMonths = holding.intervalMonths && holding.intervalMonths > 0 ? holding.intervalMonths : 1;
  const standard = getStandardPlanForInterval(intervalMonths);

  if (dueDate >= STANDARD_RATE_EFFECTIVE_DATE) {
    return {
      ratePercent: standard.ratePercent,
      intervalMonths: standard.intervalMonths,
      planName: standard.name
    };
  }

  return {
    ratePercent: holding.ratePercent != null ? holding.ratePercent : standard.ratePercent,
    intervalMonths: standard.intervalMonths,
    planName: standard.name
  };
}

/**
 * Resolves a complete ReturnPlan snapshot for any new or edited commodity (farm) holding.
 * Guarantees every farm holding binds to an explicit plan (defaulting to Monthly 5%)
 * and populates planId, planName, ratePercent, intervalMonths, and tenorMonths.
 */
export async function resolveFarmReturnPlan(
  planId?: string | null,
  durationStr?: string | null
): Promise<{
  planId: string | null;
  planName: string;
  ratePercent: number;
  intervalMonths: number;
  tenorMonths: number;
}> {
  const tenorMonths = parseDurationMonths(durationStr, 6);

  let plan = planId
    ? await prisma.returnPlan.findUnique({ where: { id: planId } })
    : null;

  if (!plan) {
    plan = await prisma.returnPlan.findFirst({
      where: { isActive: true, intervalMonths: 1 },
      orderBy: { sortOrder: 'asc' }
    });
  }

  if (plan) {
    const standard = getStandardPlanForInterval(plan.intervalMonths);
    return {
      planId: plan.id,
      planName: plan.name || standard.name,
      ratePercent: standard.ratePercent,
      intervalMonths: standard.intervalMonths,
      tenorMonths
    };
  }

  return {
    planId: null,
    planName: STANDARD_PLAN_BY_INTERVAL[1].name,
    ratePercent: STANDARD_PLAN_BY_INTERVAL[1].ratePercent,
    intervalMonths: STANDARD_PLAN_BY_INTERVAL[1].intervalMonths,
    tenorMonths
  };
}

/**
 * Generates the payout schedule for a holding based on its snapshot terms and
 * the January 1, 2027 standardized return policy.
 * Idempotent for unpaid schedules: deletes pending rows and recreates them while
 * preserving all PAID records, actual holding tenor, and fee-exempt legacy principal.
 */
export async function generatePayoutSchedule(holdingId: string) {
  const holding = await prisma.holding.findUnique({
    where: { id: holdingId },
    include: { payouts: true, opportunity: true }
  });

  if (!holding) return 0;

  if (holding.opportunity.category !== 'farm') return 0;

  // Inspect existing pending principal return before replacing pending rows
  // so legacy holdings that were exempt from the 2% trading fee keep 100% principal.
  const existingPendingPrincipal = holding.payouts.find(
    p => p.type === 'PRINCIPAL_RETURN' && p.status === 'PENDING'
  );
  const preserveFullPrincipal =
    existingPendingPrincipal != null &&
    Math.abs(existingPendingPrincipal.amount - holding.totalAmount) < 1;

  // Delete all existing PENDING payouts for this holding to recreate a clean schedule
  await prisma.payoutSchedule.deleteMany({
    where: {
      holdingId: holding.id,
      status: 'PENDING'
    }
  });

  // Re-fetch payouts to inspect only PAID records
  const paidPayouts = await prisma.payoutSchedule.findMany({
    where: {
      holdingId: holding.id,
      status: 'PAID'
    }
  });

  const paidRoiYearMonths = new Set(
    paidPayouts
      .filter(p => p.type === 'ROI' || p.type === 'DIVIDEND')
      .map(p => `${p.dueDate.getUTCFullYear()}-${String(p.dueDate.getUTCMonth() + 1).padStart(2, '0')}`)
  );

  const durationMonths =
    holding.tenorMonths && holding.tenorMonths > 0
      ? holding.tenorMonths
      : parseDurationMonths(holding.opportunity.duration, 6);

  let intervalMonths = holding.intervalMonths;
  let ratePercent = holding.ratePercent;

  // Standardized fallback: never fall back to legacy Opportunity.projectedReturn (15%)
  if (ratePercent == null || intervalMonths == null) {
    const resolved = await resolveFarmReturnPlan(holding.planId, holding.opportunity.duration);
    ratePercent = resolved.ratePercent;
    intervalMonths = resolved.intervalMonths;

    await prisma.holding.update({
      where: { id: holding.id },
      data: {
        planId: holding.planId || resolved.planId,
        planName: holding.planName || resolved.planName,
        ratePercent,
        intervalMonths,
        tenorMonths: durationMonths
      }
    });
  }

  const startDate = new Date(holding.dateAcquired);
  let createdCount = 0;

  // Generate interval ROI payouts using canonical post-2027 rate enforcement
  if (intervalMonths != null && intervalMonths > 0) {
    for (let i = intervalMonths; i <= durationMonths; i += intervalMonths) {
      const dueDate = new Date(startDate);
      dueDate.setMonth(startDate.getMonth() + i);
      const ymKey = `${dueDate.getUTCFullYear()}-${String(dueDate.getUTCMonth() + 1).padStart(2, '0')}`;

      if (!paidRoiYearMonths.has(ymKey)) {
        const effective = resolveEffectiveRoiRate({ ratePercent, intervalMonths }, dueDate);
        const amountPerPayout = Math.round(holding.totalAmount * (effective.ratePercent / 100) * 100) / 100;

        await prisma.payoutSchedule.create({
          data: {
            holdingId: holding.id,
            userId: holding.userId,
            amount: amountPerPayout,
            type: 'ROI',
            dueDate,
            status: 'PENDING'
          }
        });
        createdCount++;
      }
    }
  }

  // Generate Principal Return at maturity
  const maturityDate = holding.maturityDate ? new Date(holding.maturityDate) : new Date(startDate);
  if (!holding.maturityDate) {
    maturityDate.setMonth(startDate.getMonth() + durationMonths);
  }

  const settings = await prisma.platformSetting.findUnique({ where: { id: 'global' } });
  const tradingFeePercent = settings?.tradingFeePercentage || 2.0;
  const netPrincipal = preserveFullPrincipal
    ? holding.totalAmount
    : Math.round((holding.totalAmount - holding.totalAmount * (tradingFeePercent / 100)) * 100) / 100;

  const hasPrincipalPaid = paidPayouts.some(p => p.type === 'PRINCIPAL_RETURN');
  if (!hasPrincipalPaid) {
    await prisma.payoutSchedule.create({
      data: {
        holdingId: holding.id,
        userId: holding.userId,
        amount: netPrincipal,
        type: 'PRINCIPAL_RETURN',
        dueDate: maturityDate,
        status: 'PENDING'
      }
    });
    createdCount++;
  }

  // Ensure holding has its maturityDate and tenorMonths persisted
  if (!holding.maturityDate || !holding.tenorMonths) {
    await prisma.holding.update({
      where: { id: holding.id },
      data: {
        maturityDate: holding.maturityDate || maturityDate,
        tenorMonths: holding.tenorMonths || durationMonths
      }
    });
  }

  return createdCount;
}
