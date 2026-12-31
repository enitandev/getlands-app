import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Retired legacy endpoint.
 * Previously wiped PayoutSchedule rows and regenerated schedules using Opportunity.projectedReturn (15%).
 * Payout schedules are now managed through src/lib/payouts.ts using canonical ReturnPlan terms.
 */
export async function GET() {
  return NextResponse.json(
    {
      error: 'This legacy backfill endpoint has been retired to protect paid payout history and standardized 2027 ReturnPlan rates.'
    },
    { status: 410 }
  );
}
