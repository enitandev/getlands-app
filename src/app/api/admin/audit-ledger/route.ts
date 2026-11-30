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
    const users = await prisma.user.findMany({
      where: { role: 'customer' },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        walletBalance: true,
        transactions: {
          orderBy: { date: 'desc' }
        },
        holdings: {
          include: {
            opportunity: { select: { title: true, category: true } }
          }
        }
      }
    });

    const duplicateDepositSuspects: any[] = [];
    const walletBalanceDiscrepancies: any[] = [];
    const usersWithActiveBalances: any[] = [];
    const pendingTransactionsQueue: any[] = [];

    for (const user of users) {
      const slug = toCustomerSlug(user);

      if (user.walletBalance > 0) {
        usersWithActiveBalances.push({
          id: user.id,
          name: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          slug,
          walletBalance: user.walletBalance,
          holdingsCount: user.holdings.length,
          transactions: user.transactions
        });
      }

      const successDeposits = user.transactions.filter(
        t => t.type === 'deposit' && t.status === 'success'
      );
      for (let i = 0; i < successDeposits.length; i++) {
        for (let j = i + 1; j < successDeposits.length; j++) {
          const d1 = successDeposits[i];
          const d2 = successDeposits[j];
          if (d1.amount === d2.amount) {
            const timeDiffHours =
              Math.abs(new Date(d1.date).getTime() - new Date(d2.date).getTime()) /
              (1000 * 60 * 60);
            if (timeDiffHours <= 48) {
              duplicateDepositSuspects.push({
                userName: `${user.firstName} ${user.lastName}`.trim(),
                email: user.email,
                slug,
                amount: d1.amount,
                timeDiffHours: Math.round(timeDiffHours * 10) / 10,
                tx1: { ref: d1.reference, date: d1.date },
                tx2: { ref: d2.reference, date: d2.date }
              });
            }
          }
        }
      }

      const pendingTxs = user.transactions.filter(t => t.status === 'pending');
      for (const p of pendingTxs) {
        pendingTransactionsQueue.push({
          userName: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          slug,
          type: p.type,
          amount: p.amount,
          reference: p.reference,
          date: p.date
        });
      }

      const totalDeposits = user.transactions
        .filter(t => t.type === 'deposit' && t.status === 'success')
        .reduce((sum, t) => sum + t.amount, 0);

      const totalWithdrawals = user.transactions
        .filter(t => t.type === 'withdrawal' && t.status === 'success')
        .reduce((sum, t) => sum + t.amount, 0);

      const totalWalletInvestments = user.transactions
        .filter(
          t =>
            t.type === 'investment' &&
            t.status === 'success' &&
            t.reference?.startsWith('INV-W-')
        )
        .reduce((sum, t) => sum + t.amount, 0);

      const totalWalletReturns = user.transactions
        .filter(
          t =>
            ['roi', 'dividend', 'referral_bonus'].includes(t.type) &&
            t.status === 'success'
        )
        .reduce((sum, t) => sum + t.amount, 0);

      const calculatedBalance = Math.max(
        0,
        totalDeposits + totalWalletReturns - totalWithdrawals - totalWalletInvestments
      );
      const diff = Math.abs(user.walletBalance - calculatedBalance);
      if (diff > 1) {
        walletBalanceDiscrepancies.push({
          userName: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          slug,
          storedBalance: user.walletBalance,
          calculatedBalance,
          discrepancy: user.walletBalance - calculatedBalance,
          breakdown: {
            totalDeposits,
            totalWalletReturns,
            totalWithdrawals,
            totalWalletInvestments
          }
        });
      }
    }

    return NextResponse.json({
      success: true,
      totalCustomersAudited: users.length,
      usersWithActiveBalances,
      duplicateDepositSuspects,
      walletBalanceDiscrepancies,
      pendingTransactionsQueue
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
