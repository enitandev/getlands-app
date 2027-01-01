"use server";
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { revalidatePath } from 'next/cache';
import { generatePayoutSchedule } from '@/lib/payouts';
import { triggerReferralBonus } from '@/lib/referral';

// SETTINGS ACTIONS
export async function updatePlatformSettingsAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const companyName = formData.get('companyName') as string;
  const supportEmail = formData.get('supportEmail') as string;
  const processingFee = parseFloat(formData.get('processingFee') as string);
  
  const agentDirectCommissionFirst = parseFloat(formData.get('agentDirectCommissionFirst') as string);
  const agentDirectCommissionFuture = parseFloat(formData.get('agentDirectCommissionFuture') as string);
  const agentTier2Commission = parseFloat(formData.get('agentTier2Commission') as string);
  
  const corporateBankName = formData.get('corporateBankName') as string;
  const corporateAccountName = formData.get('corporateAccountName') as string;
  const corporateAccountNumber = formData.get('corporateAccountNumber') as string;

  await prisma.platformSetting.upsert({
    where: { id: 'global' },
    update: {
      companyName, supportEmail, processingFee, 
      agentDirectCommissionFirst, agentDirectCommissionFuture, agentTier2Commission,
      corporateBankName, corporateAccountName, corporateAccountNumber
    },
    create: {
      id: 'global',
      companyName, supportEmail, processingFee, 
      agentDirectCommissionFirst, agentDirectCommissionFuture, agentTier2Commission,
      corporateBankName, corporateAccountName, corporateAccountNumber
    }
  });

  revalidatePath('/admin/settings');
  revalidatePath('/dashboard/wallet');
  revalidatePath('/dashboard/referrals');
  revalidatePath('/dashboard');
  revalidatePath('/checkout');
}

// SALES ACTIONS
export async function createLeadAction(formData: FormData) {
  const name = ((formData.get('name') as string) || '').trim();
  const email = ((formData.get('email') as string) || '').trim().toLowerCase();
  const expressedInterest = ((formData.get('expressedInterest') as string) || '').trim();

  if (!name || !email) return;

  await prisma.lead.create({
    data: { name, email, expressedInterest }
  });

  // Notify admins of new lead
  try {
    const admins = await prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true, email: true, firstName: true }
    });
    if (admins.length > 0) {
      await prisma.notification.createMany({
        data: admins.map(adm => ({
          userId: adm.id,
          type: 'UPDATE',
          title: 'New Lead Inquiry Received',
          message: `${name} (${email}) expressed interest in ${expressedInterest || 'Getlands opportunities'}.`,
          linkUrl: '/admin/sales',
          actionText: 'View Leads'
        }))
      });

      try {
        const { sendAdminOperationalAlertEmail } = await import('@/lib/email');
        await Promise.all(
          admins
            .filter(a => a.email)
            .map(adm =>
              sendAdminOperationalAlertEmail(
                adm.email,
                adm.firstName,
                `New Lead Inquiry: ${name}`,
                `${name} (${email}) submitted an inquiry expressing interest in ${expressedInterest || 'Getlands opportunities'}.`,
                '/admin/sales',
                'Open Sales CRM'
              ).catch(err => console.error('Admin lead email error:', err))
            )
        );
      } catch (e) {
        console.error('Failed to send admin lead email:', e);
      }
    }
  } catch (err) {
    console.error('Failed to notify admins of new lead:', err);
  }

  revalidatePath('/admin/sales');
}

export async function deleteLeadAction(id: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  await prisma.lead.delete({ where: { id } });
  revalidatePath('/admin/sales');
}

export async function updateLeadStatusAction(id: string, status: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  await prisma.lead.update({
    where: { id },
    data: { status }
  });
  revalidatePath('/admin/sales');
}
export async function approveDraftHoldingAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const holdingId = formData.get('holdingId') as string;
  const holding = await prisma.holding.findUnique({ where: { id: holdingId } });
  
  if (!holding) throw new Error("Holding not found");
  if (holding.status !== 'pending') throw new Error("Holding is not pending");

  // 1. Mark as active
  await prisma.holding.update({
    where: { id: holdingId },
    data: { status: 'active', dateAcquired: new Date() }
  });

  // 2. Generate Payout Schedule
  await generatePayoutSchedule(holding.id);

  // 3. Mark the transaction as success (if linked)
  if (holding.transactionId) {
    await prisma.transaction.update({
      where: { id: holding.transactionId },
      data: { status: 'success' }
    });
  }

  // 4. Update cohort amounts if applicable
  if (holding.cohortId) {
    await prisma.cohort.update({
      where: { id: holding.cohortId },
      data: {
        committedAmount: { increment: holding.totalAmount },
        availableAmount: { decrement: holding.totalAmount },
        fundedUnits: { increment: holding.units },
        availableUnits: { decrement: holding.units }
      }
    });
  }

  // 5. Trigger Commission/Referral Engine!
  await triggerReferralBonus(holding.userId, holding.totalAmount, holding.id);

  revalidatePath('/admin/sales');
}

export async function deleteHoldingAction(holdingId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  await prisma.$transaction([
    prisma.payoutSchedule.deleteMany({ where: { holdingId } }),
    prisma.commission.deleteMany({ where: { holdingId } }),
    prisma.holding.delete({ where: { id: holdingId } })
  ]);

  const { revalidatePath } = await import('next/cache');
  revalidatePath('/admin/customers');
  revalidatePath('/admin/sales');
  return { success: true };
}

export async function approveWithdrawalAction(transactionId: string, bankReference?: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: { user: true }
  });

  if (!transaction || transaction.type !== 'withdrawal' || transaction.status !== 'pending') {
    return { error: 'Invalid or already processed transaction' };
  }

  const fee = transaction.fee ?? 0;
  const netAmount = transaction.netAmount ?? (transaction.amount - fee);
  const updatedRef = bankReference?.trim()
    ? `${transaction.reference || 'WDL'} (${bankReference.trim().toUpperCase()})`
    : transaction.reference;

  await prisma.$transaction([
    prisma.transaction.update({
      where: { id: transactionId },
      data: {
        status: 'success',
        reference: updatedRef
      }
    }),
    prisma.notification.create({
      data: {
        userId: transaction.userId,
        type: 'TRANSACTION',
        title: 'Withdrawal Sent to Your Bank',
        message: fee > 0 
          ? `Your withdrawal request of ₦${transaction.amount.toLocaleString()} (Net payout: ₦${netAmount.toLocaleString()} after ₦${fee.toLocaleString()} settlement fee) has been processed and transferred to your bank account.`
          : `Your withdrawal request of ₦${transaction.amount.toLocaleString()} has been processed and transferred to your bank account.`,
        linkUrl: '/dashboard/wallet',
        actionText: 'View Wallet'
      }
    })
  ]);

  const { sendWithdrawalProcessedEmail } = await import('@/lib/email');
  await sendWithdrawalProcessedEmail(transaction.user.email, transaction.user.firstName, transaction.amount, netAmount, fee);

  const { revalidatePath } = await import('next/cache');
  revalidatePath('/admin');
  revalidatePath('/admin/finance');
  revalidatePath(`/admin/customers/${transaction.userId}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/wallet');
  revalidatePath('/dashboard/notifications');

  return { success: true };
}

export async function rejectWithdrawalAction(transactionId: string, reason?: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: { user: true }
  });

  if (!transaction || transaction.type !== 'withdrawal' || transaction.status !== 'pending') {
    return { error: 'Invalid or already processed withdrawal request' };
  }

  await prisma.$transaction([
    prisma.transaction.update({
      where: { id: transactionId },
      data: { status: 'failed' }
    }),
    prisma.user.update({
      where: { id: transaction.userId },
      data: { walletBalance: { increment: transaction.amount } }
    }),
    prisma.notification.create({
      data: {
        userId: transaction.userId,
        type: 'SYSTEM',
        title: 'Withdrawal Request Returned to Wallet',
        message: `Your withdrawal request of ₦${transaction.amount.toLocaleString()} could not be completed and the full amount has been refunded to your wallet balance.${reason ? ` Reason: ${reason}` : ' Please verify your bank details in Settings or contact support.'}`,
        linkUrl: '/dashboard/wallet',
        actionText: 'View Wallet'
      }
    })
  ]);

  try {
    const { sendWithdrawalRejectedEmail } = await import('@/lib/email');
    await sendWithdrawalRejectedEmail(transaction.user.email, transaction.user.firstName, transaction.amount, reason);
  } catch (e) {
    console.error("Failed to send withdrawal rejection email:", e);
  }

  const { revalidatePath } = await import('next/cache');
  revalidatePath('/admin');
  revalidatePath('/admin/finance');
  revalidatePath(`/admin/customers/${transaction.userId}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/wallet');
  revalidatePath('/dashboard/notifications');

  return { success: true };
}

export async function releaseDueCommissionsAction() {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  // Call the same logic as the cron job via fetch
  // Wait, I can just copy the logic or call the endpoint.
  // Actually, Server Actions can just do it directly.
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const pendingCommissions = await prisma.commission.findMany({
      where: {
        status: 'PENDING',
        createdAt: { lte: sevenDaysAgo }
      },
      include: { holding: true, agent: true }
    });

    if (pendingCommissions.length === 0) return { success: true, count: 0 };

    let releasedCount = 0;
    for (const commission of pendingCommissions) {
      if (!commission.holding || ['cancelled', 'refunded'].includes(commission.holding.status.toLowerCase())) {
        await prisma.commission.update({ where: { id: commission.id }, data: { status: 'VOID' } });
        continue;
      }
      if (commission.holding.status.toLowerCase() === 'pending') continue;

      const transactions = [
        prisma.commission.update({ where: { id: commission.id }, data: { status: 'PAID' } }),
        prisma.user.update({ where: { id: commission.agentId }, data: { walletBalance: { increment: commission.amount } } }),
        prisma.transaction.create({
          data: { userId: commission.agentId, type: 'commission_payout', amount: commission.amount, status: 'success', reference: `COMM-${commission.id.substring(0, 8).toUpperCase()}` }
        }),
        prisma.notification.create({
          data: {
            userId: commission.agentId,
            title: "Commission Released to Wallet!",
            message: `Your ₦${commission.amount.toLocaleString()} commission has exited escrow and is now in your wallet. To receive it in your bank account, submit a withdrawal request from your Wallet (processed within 24 to 48 hours).`,
            type: "TRANSACTION",
            linkUrl: "/dashboard/wallet?withdraw=true",
            actionText: "Withdraw to Bank"
          }
        })
      ];
      await prisma.$transaction(transactions);
      
      const { sendCommissionPaidEmail } = await import('@/lib/email');
      await sendCommissionPaidEmail(
        commission.agent.email,
        commission.agent.firstName,
        commission.amount,
        'wallet',
        { holdingRef: commission.holding?.referenceCode || undefined }
      );
      releasedCount++;
    }
    revalidatePath('/admin/finance');
    revalidatePath('/admin/sales');
    return { success: true, count: releasedCount };
  } catch (error: any) {
    throw new Error(error.message);
  }
}
