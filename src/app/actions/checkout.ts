"use server";
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { triggerReferralBonus } from '@/lib/referral';
import { generatePayoutSchedule, resolveFarmReturnPlan } from '@/lib/payouts';
import { savePaymentReceipt } from '@/lib/receiptStorage';

async function checkCustomer() {
  const session = await getSession();
  if (!session || !session.userId) {
    throw new Error('Unauthorized');
  }
  return session.userId as string;
}

export async function fundWalletAction(formData: FormData) {
  const userId = await checkCustomer();
  const amountStr = formData.get('amount') as string;
  const amount = parseFloat(amountStr);
  const receiptFile = formData.get('receipt') as File | null;
  
  if (isNaN(amount) || amount <= 0) {
    throw new Error('Invalid deposit amount');
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, email: true }
  });

  // Idempotency / Deduplication Guard:
  // If an unverified pending deposit of the same amount exists within the last 24 hours,
  // update its receipt rather than creating duplicate pending transactions.
  const existingPendingDeposit = await prisma.transaction.findFirst({
    where: {
      userId,
      type: 'deposit',
      status: 'pending',
      amount,
      date: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
    },
    orderBy: { date: 'desc' }
  });

  if (existingPendingDeposit) {
    if (receiptFile && receiptFile.size > 0) {
      await savePaymentReceipt(existingPendingDeposit.reference, receiptFile);
    }
    revalidatePath('/dashboard/wallet');
    revalidatePath('/admin/finance');
    redirect('/dashboard/wallet');
    return;
  }
  
  const reference = `DEP-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;

  const tx = await prisma.transaction.create({
    data: {
      userId,
      type: 'deposit',
      amount,
      status: 'pending',
      reference
    }
  });

  if (receiptFile && receiptFile.size > 0) {
    await savePaymentReceipt(tx.reference, receiptFile);
  }

  // Notify Customer
  await prisma.notification.create({
    data: {
      userId,
      type: 'TRANSACTION',
      title: 'Deposit Receipt Submitted',
      message: `Your wallet deposit receipt for ₦${amount.toLocaleString()} (${reference}) has been received and is pending verification by our finance team.`,
      linkUrl: '/dashboard/wallet',
      actionText: 'View Wallet'
    }
  });

  // Notify Admins + send operational email alert
  const admins = await prisma.user.findMany({
    where: { role: 'admin' },
    select: { id: true, firstName: true, email: true }
  });
  if (admins.length > 0) {
    const customerLabel = user ? `${user.firstName} ${user.lastName}` : 'A customer';
    await prisma.notification.createMany({
      data: admins.map(adm => ({
        userId: adm.id,
        type: 'TRANSACTION',
        title: 'New Wallet Deposit Pending Verification',
        message: `${customerLabel} submitted a wallet deposit of ₦${amount.toLocaleString()} (Ref: ${reference}).`,
        linkUrl: '/admin/finance?tab=pending',
        actionText: 'Verify Receipt'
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
              `New Wallet Deposit Pending: ₦${amount.toLocaleString()}`,
              `${customerLabel} submitted a wallet deposit receipt of ₦${amount.toLocaleString()} (Ref: ${reference}) awaiting finance verification.`,
              '/admin/finance?tab=pending',
              'Verify Receipt'
            ).catch(err => console.error('Admin deposit email error:', err))
          )
      );
    } catch (e) {
      console.error('Failed to send admin deposit email:', e);
    }
  }

  revalidatePath('/dashboard/wallet');
  revalidatePath('/admin');
  revalidatePath('/admin/finance');
  redirect('/dashboard/wallet');
}

export async function checkoutAction(formData: FormData) {
  const userId = await checkCustomer();
  const opportunityId = formData.get('opportunityId') as string;
  const paymentMethod = formData.get('paymentMethod') as string; // 'wallet' or 'transfer'
  const totalAmount = parseFloat(formData.get('totalAmount') as string);
  const units = parseFloat((formData.get('units') as string) || '1');
  const cohortId = formData.get('cohortId') as string | null;
  const planId = formData.get('planId') as string | null;

  if (!opportunityId || isNaN(totalAmount) || totalAmount <= 0) {
    throw new Error('Invalid checkout parameters');
  }
  
  const [user, opp] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.opportunity.findUnique({ where: { id: opportunityId }, select: { id: true, title: true, category: true, duration: true } })
  ]);
  if (!user) throw new Error('User not found');

  let planData = {};
  if (opp?.category === 'farm') {
    planData = await resolveFarmReturnPlan(planId, opp.duration);
  } else if (planId) {
    const plan = await prisma.returnPlan.findUnique({ where: { id: planId } });
    if (plan) {
      planData = {
        planId: plan.id,
        planName: plan.name,
        ratePercent: plan.ratePercent,
        intervalMonths: plan.intervalMonths
      };
    }
  }

  if (paymentMethod === 'wallet') {
    if (user.walletBalance < totalAmount) {
      throw new Error('Insufficient wallet balance');
    }

    // Idempotency Guard for Wallet Checkout (within last 30s)
    const existingWalletTx = await prisma.transaction.findFirst({
      where: {
        userId,
        type: 'investment',
        status: 'success',
        amount: totalAmount,
        date: { gte: new Date(Date.now() - 30 * 1000) }
      },
      orderBy: { date: 'desc' }
    });

    if (existingWalletTx) {
      redirect('/dashboard/holdings');
      return;
    }

    // 1. Atomically deduct wallet (only if balance >= totalAmount), create transaction & active holding
    const { holding } = await prisma.$transaction(async (dbTx) => {
      const updated = await dbTx.user.updateMany({
        where: {
          id: userId,
          walletBalance: { gte: totalAmount }
        },
        data: { walletBalance: { decrement: totalAmount } }
      });

      if (updated.count === 0) {
        throw new Error('Insufficient wallet balance');
      }

      const tx = await dbTx.transaction.create({
        data: {
          userId,
          type: 'investment',
          amount: totalAmount,
          status: 'success',
          reference: `INV-W-${Math.random().toString(36).substring(2, 9).toUpperCase()}`
        }
      });

      const createdHolding = await dbTx.holding.create({
        data: {
          userId,
          opportunityId,
          cohortId,
          totalAmount,
          units,
          status: 'active',
          transactionId: tx.id,
          referenceCode: tx.reference,
          paymentStatus: 'paid_in_full',
          totalContractPrice: totalAmount,
          ...planData
        }
      });

      return { tx, holding: createdHolding };
    });

    // Generate schedule
    await generatePayoutSchedule(holding.id);

    // 4. Update cohort committed amount if applicable
    if (cohortId) {
      await prisma.cohort.update({
        where: { id: cohortId },
        data: {
          committedAmount: { increment: totalAmount },
          availableAmount: { decrement: totalAmount },
          fundedUnits: { increment: units },
          availableUnits: { decrement: units }
        }
      });
    }

    // 5. Trigger Referral Bonus if applicable
    await triggerReferralBonus(user.id, totalAmount, holding.id);

    // 6. Notify Customer
    let notifTitle = "Investment Verified & Active";
    let notifMessage = `Your payment of ₦${totalAmount.toLocaleString()} for ${opp?.title || 'your investment'} was completed via wallet balance.`;

    if (opp?.category === 'land') {
      notifTitle = "Land Acquisition Confirmed (Paid in Full)";
      notifMessage = `Your acquisition of ${units} plot(s) in ${opp?.title || 'Land'} is complete! Your official 6-page Deed of Assignment, Land Allocation Certificate, and Payment Receipt are ready for download.`;
    } else if (opp?.category === 'farm') {
      notifTitle = "Commodity Cycle Subscription Active";
      notifMessage = `Your subscription of ${units} unit(s) in ${opp?.title || 'Farm'} is active! Your Subscription Agreement and Allocation Certificate are ready for download.`;
    } else if (opp?.category === 'land_banking') {
      notifTitle = "Land Banking Investment Active";
      notifMessage = `Your investment of ${units} unit(s) in ${opp?.title || 'Land Banking'} is active! Your Buyback Guarantee and Allocation Certificate are ready for download.`;
    }

    await prisma.notification.create({
      data: {
        userId,
        type: 'TRANSACTION',
        title: notifTitle,
        message: notifMessage,
        linkUrl: `/dashboard/holdings/${holding.id}`,
        actionText: 'View Documents'
      }
    });

    // 7. Notify Admins
    const admins = await prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true }
    });
    if (admins.length > 0) {
      await prisma.notification.createMany({
        data: admins.map(adm => ({
          userId: adm.id,
          type: 'TRANSACTION',
          title: 'New Investment Completed (Wallet)',
          message: `${user.firstName} ${user.lastName} completed an investment of ₦${totalAmount.toLocaleString()} for ${opp?.title || 'an opportunity'} via wallet balance.`,
          linkUrl: '/admin/finance',
          actionText: 'View Accounting'
        }))
      });
    }

    // 8. Send Confirmation Email
    if (user.email && opp?.title) {
      try {
        const { sendNewInvestmentEmail } = await import('@/lib/email');
        await sendNewInvestmentEmail(
          user.email,
          user.firstName,
          opp.title,
          units,
          null,
          {
            category: opp.category,
            paymentStatus: 'paid_in_full',
            holdingId: holding.id
          }
        );
      } catch (emailErr) {
        console.error("Failed to send investment confirmation email:", emailErr);
      }
    }

    revalidatePath('/dashboard');
    revalidatePath('/dashboard/holdings');
    revalidatePath('/dashboard/wallet');
    revalidatePath('/admin');
    revalidatePath('/admin/finance');
    redirect('/dashboard/holdings');

  } else {
    // Bank Transfer Route
    const receiptFile = formData.get('receipt') as File | null;

    // Idempotency / Deduplication Guard:
    const existingPendingTx = await prisma.transaction.findFirst({
      where: {
        userId,
        type: 'investment',
        status: 'pending',
        amount: totalAmount,
        date: { gte: new Date(Date.now() - 60 * 1000) }
      },
      orderBy: { date: 'desc' }
    });

    if (existingPendingTx) {
      if (receiptFile && receiptFile.size > 0) {
        await savePaymentReceipt(existingPendingTx.reference, receiptFile);
      }
      revalidatePath('/dashboard/holdings');
      revalidatePath('/admin/finance');
      redirect('/dashboard/holdings');
      return;
    }

    const reference = `INV-B-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;

    // Create pending transaction
    const tx = await prisma.transaction.create({
      data: {
        userId,
        type: 'investment',
        amount: totalAmount,
        status: 'pending',
        reference
      }
    });

    // Save receipt to Supabase Storage (and local dev fallback)
    if (receiptFile && receiptFile.size > 0) {
      await savePaymentReceipt(tx.reference, receiptFile);
    }

    // Create pending holding linked to transactionId AND referenceCode
    await prisma.holding.create({
      data: {
        userId,
        opportunityId,
        cohortId,
        totalAmount,
        units,
        status: 'pending',
        transactionId: tx.id,
        referenceCode: tx.reference,
        paymentStatus: 'paid_in_full',
        totalContractPrice: totalAmount,
        ...planData
      }
    });

    // Notify Customer
    await prisma.notification.create({
      data: {
        userId,
        type: 'TRANSACTION',
        title: 'Payment Proof Submitted',
        message: `Your payment receipt of ₦${totalAmount.toLocaleString()} for ${opp?.title || 'your investment'} (Ref: ${reference}) has been submitted and is awaiting verification.`,
        linkUrl: '/dashboard/holdings',
        actionText: 'View Holdings'
      }
    });

    // Notify Admins + send operational email alert
    const admins = await prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true, firstName: true, email: true }
    });
    if (admins.length > 0) {
      await prisma.notification.createMany({
        data: admins.map(adm => ({
          userId: adm.id,
          type: 'TRANSACTION',
          title: 'New Investment Transfer Pending Verification',
          message: `${user.firstName} ${user.lastName} uploaded payment proof of ₦${totalAmount.toLocaleString()} for ${opp?.title || 'an opportunity'} (Ref: ${reference}).`,
          linkUrl: '/admin/finance?tab=pending',
          actionText: 'Verify Payment'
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
                `New Investment Transfer: ₦${totalAmount.toLocaleString()}`,
                `${user.firstName} ${user.lastName} uploaded bank transfer proof of ₦${totalAmount.toLocaleString()} for ${opp?.title || 'an opportunity'} (Ref: ${reference}).`,
                '/admin/finance?tab=pending',
                'Verify Payment'
              ).catch(err => console.error('Admin investment email error:', err))
            )
        );
      } catch (e) {
        console.error('Failed to send admin investment alert email:', e);
      }
    }

    revalidatePath('/dashboard');
    revalidatePath('/dashboard/holdings');
    revalidatePath('/dashboard/wallet');
    revalidatePath('/admin');
    revalidatePath('/admin/finance');
    redirect('/dashboard/holdings');
  }
}

export async function uploadTransactionReceiptAction(formData: FormData) {
  const session = await getSession();
  if (!session?.userId) {
    return { error: 'Unauthorized' };
  }

  const reference = (formData.get('reference') as string)?.trim();
  const receiptFile = formData.get('receipt') as File | null;

  if (!reference) {
    return { error: 'Transaction reference is required' };
  }

  if (!receiptFile || receiptFile.size <= 0) {
    return { error: 'Please select a valid receipt image or PDF file' };
  }

  if (receiptFile.size > 10 * 1024 * 1024) {
    return { error: 'File size exceeds 10MB limit' };
  }

  // Verify permission: either admin, or owner of transaction/holding, or agent of the client
  if (session.role !== 'admin') {
    const tx = await prisma.transaction.findUnique({
      where: { reference },
      include: { user: { select: { id: true, referredById: true } } }
    });

    const holding = !tx
      ? await prisma.holding.findUnique({
          where: { referenceCode: reference },
          include: { user: { select: { id: true, referredById: true } } }
        })
      : null;

    const ownerId = tx?.userId || holding?.userId;
    const agentId = tx?.user?.referredById || holding?.user?.referredById;

    if (ownerId !== session.userId && agentId !== session.userId) {
      return { error: 'You do not have permission to upload a receipt for this reference' };
    }
  }

  const result = await savePaymentReceipt(reference, receiptFile);
  if (!result.saved) {
    return { error: result.error || 'Failed to store receipt file' };
  }

  revalidatePath('/dashboard/wallet');
  revalidatePath('/dashboard/holdings');
  revalidatePath('/admin/finance');
  revalidatePath('/admin/sales');

  return {
    success: true,
    filename: result.filename,
    url: result.url
  };
}
