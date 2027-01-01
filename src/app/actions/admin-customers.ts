"use server";
import { getSession, createSession } from "@/lib/session";
import { prisma } from '@/lib/prisma';
import { sendClaimAccountEmail, sendNewInvestmentEmail, sendDeedUnlockedEmail } from '@/lib/email';
import { triggerReferralBonus } from '@/lib/referral';
import { generatePayoutSchedule, resolveFarmReturnPlan } from '@/lib/payouts';
import { revalidatePath } from 'next/cache';
import crypto from 'crypto';

export async function addLegacyCustomerAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const firstName = ((formData.get('firstName') as string) || '').trim();
  const lastName = ((formData.get('lastName') as string) || '').trim();
  const email = ((formData.get('email') as string) || '').trim().toLowerCase();
  const phone = formData.get('phone') as string;

  if (!firstName || !lastName || !email) return { error: 'Missing required fields' };

  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (existing) return { error: 'Customer with this email already exists' };

  // Generate random password (will not be used by the user, but required by schema)
  const bcrypt = require('bcryptjs');
  const tempPassword = crypto.randomBytes(16).toString('hex') + '!A1';
  const hashedPassword = await bcrypt.hash(tempPassword, 10);

  // Generate cryptographically secure reset token for account claiming
  const resetToken = crypto.randomBytes(32).toString('hex');
  // Set expiry to 7 days for claim links
  const resetExpires = new Date(Date.now() + 7 * 24 * 3600000);

  const sendEmail = formData.get('sendEmail') === 'on';

  const user = await prisma.user.create({
    data: {
      firstName,
      lastName,
      email,
      phoneNumber: phone,
      role: 'customer',
      password: hashedPassword,
      resetPasswordToken: resetToken,
      resetPasswordExpires: resetExpires
    }
  });

  if (sendEmail) {
    await sendClaimAccountEmail(user.email, user.firstName, resetToken);
  }
  revalidatePath('/admin/customers');

  return { success: true };
}

export async function assignOpportunityAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = formData.get('userId') as string;
  const opportunityId = formData.get('opportunityId') as string;
  const amountPaid = parseFloat(formData.get('amountPaid') as string);
  const units = parseFloat(formData.get('units') as string);
  const dateAcquiredStr = formData.get('dateAcquired') as string;
  const planId = formData.get('planId') as string | null;
  const plotNumber = (formData.get('plotNumber') as string) || null;
  const paymentStatus = (formData.get('paymentStatus') as string) || 'paid_in_full';
  const totalContractPriceRaw = parseFloat(formData.get('totalContractPrice') as string);
  const totalContractPrice = !isNaN(totalContractPriceRaw) && totalContractPriceRaw > 0 ? totalContractPriceRaw : amountPaid;
  const deductFromWallet = formData.get('deductFromWallet') === 'on' || formData.get('deductFromWallet') === 'true';
  
  if (!userId || !opportunityId || isNaN(amountPaid) || isNaN(units)) {
    return { error: 'Invalid input data' };
  }

  const dateAcquired = dateAcquiredStr ? new Date(dateAcquiredStr) : new Date();

  const user = await prisma.user.findUnique({ where: { id: userId } });
  const opportunity = await prisma.opportunity.findUnique({ 
    where: { id: opportunityId },
    include: { cohorts: { where: { status: 'OPEN' }, take: 1 } }
  });

  if (!user || !opportunity) return { error: 'User or Opportunity not found' };

  if (deductFromWallet && user.walletBalance < amountPaid) {
    return {
      error: `Cannot deduct from wallet: customer wallet balance (₦${user.walletBalance.toLocaleString()}) is less than amount paid (₦${amountPaid.toLocaleString()}).`
    };
  }

  let planData = {};
  if (opportunity.category === 'farm') {
    planData = await resolveFarmReturnPlan(planId, opportunity.duration);
  }

  const activeCohort = opportunity.cohorts.length > 0 ? opportunity.cohorts[0] : null;

  // Generate unique reference
  const reference = deductFromWallet
    ? `INV-W-${Date.now()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`
    : `REF-${Date.now()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

  // If deducting from wallet balance, decrement the user wallet
  if (deductFromWallet) {
    await prisma.user.update({
      where: { id: userId },
      data: { walletBalance: { decrement: amountPaid } }
    });
  }

  // 1. Create Transaction
  const transaction = await prisma.transaction.create({
    data: {
      userId,
      type: 'investment',
      amount: amountPaid,
      status: 'success',
      reference,
      date: dateAcquired
    }
  });

  // 2. Create Holding
  const holding = await prisma.holding.create({
    data: {
      userId,
      opportunityId,
      cohortId: activeCohort ? activeCohort.id : undefined,
      totalAmount: amountPaid,
      units,
      dateAcquired,
      status: 'active',
      plotNumber,
      paymentStatus,
      totalContractPrice,
      ...planData
    }
  });

  // Generate schedule
  await generatePayoutSchedule(holding.id);

  // Trigger Referral / Sales Agent Commission Engine if customer was referred
  await triggerReferralBonus(userId, amountPaid, holding.id);

  // 3. Update Cohort funding progress if it exists
  if (activeCohort) {
    await prisma.cohort.update({
      where: { id: activeCohort.id },
      data: {
        committedAmount: { increment: amountPaid },
        fundedUnits: { increment: units },
        availableAmount: { decrement: amountPaid },
        availableUnits: { decrement: units }
      }
    });
  }

  // 3. Send email notification
  // If user has an active reset token (e.g. they are a new legacy customer who hasn't claimed their account)
  // we pass it so the email button says "Set Password & View Portfolio" instead of just "View Portfolio"
  let token = null;
  if (user.resetPasswordToken && user.resetPasswordExpires && user.resetPasswordExpires > new Date()) {
    token = user.resetPasswordToken;
  }
  await sendNewInvestmentEmail(user.email, user.firstName, opportunity.title, units, token, {
    category: opportunity.category,
    paymentStatus,
    holdingId: holding.id
  });

  // 4. Create In-App Notification for customer
  let notifTitle = `Asset Allocation: ${opportunity.title}`;
  let notifMessage = `You have been allocated ${units} unit(s) of ${opportunity.title} (₦${amountPaid.toLocaleString()}). Your investment schedule and legal agreements are now active.`;

  if (opportunity.category === 'land') {
    if (paymentStatus === 'installment') {
      notifTitle = `Land Allocation (Installment): ${opportunity.title}`;
      notifMessage = `You have been allocated ${units} plot(s) in ${opportunity.title} under an installment plan. Your Land Allocation Certificate and Contract of Sale are ready. Deed of Assignment will unlock upon 100% liquidation.`;
    } else {
      notifTitle = `Land Allocation (Paid in Full): ${opportunity.title}`;
      notifMessage = `You have been allocated ${units} plot(s) in ${opportunity.title}. Your official 6-page Deed of Assignment, Land Allocation Certificate, and Receipt are ready for download.`;
    }
  } else if (opportunity.category === 'farm') {
    notifTitle = `Commodity Allocation: ${opportunity.title}`;
    notifMessage = `You have been allocated ${units} unit(s) of ${opportunity.title}. Your Subscription Agreement and Allocation Certificate are ready for download.`;
  } else if (opportunity.category === 'land_banking') {
    notifTitle = `Land Banking Allocation: ${opportunity.title}`;
    notifMessage = `You have been allocated ${units} unit(s) of ${opportunity.title}. Your Buyback Guarantee and Allocation Certificate are ready for download.`;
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

  revalidatePath('/admin/customers');
  revalidatePath(`/admin/customers/${userId}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/holdings');

  return { success: true };
}

export async function deleteCustomerAction(userId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userHoldings = await prisma.holding.findMany({
    where: { userId },
    select: { id: true }
  });
  const holdingIds = userHoldings.map(h => h.id);

  await prisma.$transaction([
    prisma.payoutSchedule.deleteMany({
      where: { OR: [{ userId }, { holdingId: { in: holdingIds } }] }
    }),
    prisma.commission.deleteMany({
      where: { OR: [{ agentId: userId }, { holdingId: { in: holdingIds } }] }
    }),
    prisma.notification.deleteMany({ where: { userId } }),
    prisma.bankAccount.deleteMany({ where: { userId } }),
    prisma.message.deleteMany({ where: { senderId: userId } }),
    prisma.conversation.deleteMany({
      where: { OR: [{ customerId: userId }, { agentId: userId }] }
    }),
    prisma.holding.deleteMany({ where: { userId } }),
    prisma.transaction.deleteMany({ where: { userId } }),
    prisma.user.delete({ where: { id: userId } })
  ]);
  
  revalidatePath('/admin/customers');
  revalidatePath('/admin/finance');
  revalidatePath('/admin/sales');
  return { success: true };
}

export async function sendInviteAction(userId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: 'User not found' };

  const resetToken = crypto.randomBytes(32).toString('hex');
  const resetExpires = new Date(Date.now() + 7 * 24 * 3600000);

  await prisma.user.update({
    where: { id: userId },
    data: {
      resetPasswordToken: resetToken,
      resetPasswordExpires: resetExpires
    }
  });

  await sendClaimAccountEmail(user.email, user.firstName, resetToken);
  return { success: true, claimUrl: `https://getlands.ng/reset-password?token=${resetToken}` };
}

export async function generateClaimLinkAction(userId: string, sendEmail: boolean = false) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: 'User not found' };

  const resetToken = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
  const resetExpires = new Date(Date.now() + 7 * 24 * 3600000);

  await prisma.user.update({
    where: { id: userId },
    data: {
      resetPasswordToken: resetToken,
      resetPasswordExpires: resetExpires
    }
  });

  if (sendEmail) {
    await sendClaimAccountEmail(user.email, user.firstName, resetToken);
  }

  return {
    success: true,
    claimUrl: `https://getlands.ng/reset-password?token=${resetToken}`
  };
}

export async function updateCustomerProfileAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = formData.get('userId') as string;
  if (!userId) return { error: 'Missing user ID' };

  const firstName = (formData.get('firstName') as string)?.trim();
  const lastName = (formData.get('lastName') as string)?.trim();
  const email = (formData.get('email') as string)?.trim().toLowerCase();
  const phoneNumber = (formData.get('phoneNumber') as string)?.trim() || null;
  const homeAddress = (formData.get('homeAddress') as string)?.trim() || null;
  const kycStatus = (formData.get('kycStatus') as string) || 'unverified';
  const kycTierRaw = parseInt(formData.get('kycTier') as string, 10);
  const kycTier = !isNaN(kycTierRaw) ? kycTierRaw : 1;

  const nextOfKinName = (formData.get('nextOfKinName') as string)?.trim() || null;
  const nextOfKinPhone = (formData.get('nextOfKinPhone') as string)?.trim() || null;
  const nextOfKinEmail = (formData.get('nextOfKinEmail') as string)?.trim() || null;
  const nextOfKinRelationship = (formData.get('nextOfKinRelationship') as string)?.trim() || null;
  const referralCode = (formData.get('referralCode') as string)?.trim() || null;
  const referredByIdRaw = (formData.get('referredById') as string)?.trim();
  const referredById = referredByIdRaw === '' ? null : referredByIdRaw;

  if (!firstName || !lastName || !email) {
    return { error: 'First name, last name, and email are required.' };
  }

  try {
    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        firstName,
        lastName,
        email,
        phoneNumber,
        homeAddress,
        kycStatus,
        kycTier,
        nextOfKinName,
        nextOfKinPhone,
        nextOfKinEmail,
        nextOfKinRelationship,
        ...(referralCode ? { referralCode } : {}),
        ...(referredById !== undefined ? { referredById } : {})
      }
    });

    revalidatePath('/admin/customers');
    revalidatePath(`/admin/customers/${userId}`);
    return { success: true, user: updated };
  } catch (err: any) {
    return { error: err.message || 'Failed to update customer profile' };
  }
}

export async function upsertCustomerBankAccountAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = formData.get('userId') as string;
  const bankName = (formData.get('bankName') as string)?.trim();
  const accountNumber = (formData.get('accountNumber') as string)?.trim();
  const accountName = (formData.get('accountName') as string)?.trim();

  if (!userId || !bankName || !accountNumber || !accountName) {
    return { error: 'Bank name, account number, and account name are all required.' };
  }

  try {
    await prisma.$transaction([
      prisma.bankAccount.updateMany({
        where: { userId, status: 'active' },
        data: { status: 'retired' }
      }),
      prisma.bankAccount.create({
        data: {
          userId,
          bankName,
          accountNumber,
          accountName,
          status: 'active'
        }
      }),
      prisma.user.update({
        where: { id: userId },
        data: {
          bankName,
          accountNumber,
          accountName
        }
      })
    ]);

    revalidatePath('/admin/customers');
    revalidatePath(`/admin/customers/${userId}`);
    revalidatePath('/admin/finance');
    revalidatePath('/admin/sales');
    return { success: true };
  } catch (err: any) {
    return { error: err.message || 'Failed to save bank account details' };
  }
}

export async function editCustomerHoldingAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const holdingId = formData.get('holdingId') as string;
  const opportunityId = formData.get('opportunityId') as string;
  const totalAmount = parseFloat(formData.get('totalAmount') as string);
  const units = parseFloat(formData.get('units') as string);
  const dateAcquiredStr = formData.get('dateAcquired') as string;
  const status = (formData.get('status') as string) || 'active';
  const planId = (formData.get('planId') as string) || null;
  const recalculatePayouts = formData.get('recalculatePayouts') === 'on' || formData.get('recalculatePayouts') === 'true';
  const plotNumber = (formData.get('plotNumber') as string) || null;
  const paymentStatus = (formData.get('paymentStatus') as string) || 'paid_in_full';
  const totalContractPriceRaw = parseFloat(formData.get('totalContractPrice') as string);
  const totalContractPrice = !isNaN(totalContractPriceRaw) && totalContractPriceRaw > 0 ? totalContractPriceRaw : totalAmount;

  if (!holdingId || isNaN(totalAmount) || isNaN(units)) {
    return { error: 'Invalid holding details provided.' };
  }

  try {
    const existingHolding = await prisma.holding.findUnique({
      where: { id: holdingId },
      include: { opportunity: true }
    });
    if (!existingHolding) return { error: 'Holding not found' };

    const targetOppId = opportunityId || existingHolding.opportunityId;
    const opportunity = await prisma.opportunity.findUnique({ where: { id: targetOppId } });

    let planData: any = {};
    if (planId) {
      const resolved = await resolveFarmReturnPlan(planId, opportunity?.duration);
      planData = {
        planId: resolved.planId,
        planName: resolved.planName,
        ratePercent: resolved.ratePercent,
        intervalMonths: resolved.intervalMonths,
        tenorMonths: existingHolding.tenorMonths || resolved.tenorMonths
      };
    }

    const dateAcquired = dateAcquiredStr ? new Date(dateAcquiredStr) : existingHolding.dateAcquired;

    await prisma.holding.update({
      where: { id: holdingId },
      data: {
        opportunityId: targetOppId,
        totalAmount,
        units,
        dateAcquired,
        status,
        plotNumber,
        paymentStatus,
        totalContractPrice,
        ...planData
      }
    });

    if (recalculatePayouts) {
      // Remove unpaid scheduled payouts and regenerate from the updated holding terms
      await prisma.payoutSchedule.deleteMany({
        where: { holdingId, status: 'PENDING' }
      });
      await generatePayoutSchedule(holdingId);
    }

    if (existingHolding.paymentStatus !== 'paid_in_full' && paymentStatus === 'paid_in_full') {
      const oppTitle = opportunity?.title || existingHolding.opportunity?.title || 'your property';

      await prisma.notification.create({
        data: {
          userId: existingHolding.userId,
          title: "Deed of Assignment Unlocked!",
          message: `Your land acquisition for ${oppTitle} is now 100% liquidated! Your official 6-page Deed of Assignment has been unlocked and is ready for download.`,
          type: "TRANSACTION",
          linkUrl: `/dashboard/holdings/${holdingId}`,
          actionText: "Download Deed"
        }
      });

      const customer = await prisma.user.findUnique({
        where: { id: existingHolding.userId },
        select: { email: true, firstName: true }
      });

      if (customer?.email) {
        try {
          await sendDeedUnlockedEmail(
            customer.email,
            customer.firstName,
            oppTitle,
            holdingId
          );
        } catch (emailErr) {
          console.error("Failed to send deed unlocked email:", emailErr);
        }
      }
    }

    revalidatePath('/admin/customers');
    revalidatePath(`/admin/customers/${existingHolding.userId}`);
    revalidatePath('/admin/finance');
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/holdings');
    return { success: true };
  } catch (err: any) {
    return { error: err.message || 'Failed to update holding' };
  }
}

export async function adjustCustomerWalletAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = formData.get('userId') as string;
  const mode = (formData.get('mode') as string) || 'credit'; // 'credit' | 'deduct'
  const amount = parseFloat(formData.get('amount') as string);
  const reason = ((formData.get('reason') as string) || '').trim() || 'Admin wallet adjustment';
  const notifyUser = formData.get('notifyUser') === 'on' || formData.get('notifyUser') === 'true';

  if (!userId || isNaN(amount) || amount <= 0) {
    return { error: 'Please enter a valid positive amount.' };
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: 'User not found' };

  if (mode === 'deduct' && amount > user.walletBalance) {
    return {
      error: `Deduction exceeds current wallet balance (${user.walletBalance.toLocaleString()}).`
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          walletBalance: mode === 'credit' ? { increment: amount } : { decrement: amount }
        }
      });

      await tx.transaction.create({
        data: {
          userId,
          type: mode === 'credit' ? 'deposit' : 'offline_settlement_reconciliation',
          amount,
          status: 'success',
          reference: `ADM-${mode === 'credit' ? 'CR' : 'DR'}-${Date.now().toString().slice(-6)}`
        }
      });

      if (notifyUser) {
        await tx.notification.create({
          data: {
            userId,
            type: 'TRANSACTION',
            title: mode === 'credit' ? 'Wallet Credited' : 'Wallet Balance Adjusted',
            message:
              mode === 'credit'
                ? `Your wallet has been credited with ₦${amount.toLocaleString()} (${reason}).`
                : `Your wallet balance was adjusted by -₦${amount.toLocaleString()} (${reason}).`,
            linkUrl: '/dashboard/wallet',
            actionText: 'View Wallet'
          }
        });
      }
    });

    if (notifyUser) {
      const { sendWalletCreditEmail, sendWalletReconciliationEmail } = await import('@/lib/email');
      if (mode === 'credit') {
        await sendWalletCreditEmail(user.email, user.firstName, amount, reason);
      } else {
        await sendWalletReconciliationEmail(user.email, user.firstName, amount, reason);
      }
    }

    revalidatePath('/admin/customers');
    revalidatePath(`/admin/customers/${userId}`);
    revalidatePath('/admin/finance');
    revalidatePath('/dashboard/wallet');
    return { success: true };
  } catch (err: any) {
    return { error: err.message || 'Failed to adjust wallet balance' };
  }
}

export async function createCustomPayoutAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = formData.get('userId') as string;
  const holdingId = formData.get('holdingId') as string;
  const amount = parseFloat(formData.get('amount') as string);
  const dueDateStr = formData.get('dueDate') as string;
  const type = (formData.get('type') as string) || 'ROI';

  if (!userId || !holdingId || isNaN(amount) || amount <= 0 || !dueDateStr) {
    return { error: 'Please fill in all payout fields.' };
  }

  try {
    await prisma.payoutSchedule.create({
      data: {
        userId,
        holdingId,
        amount,
        type,
        dueDate: new Date(dueDateStr),
        status: 'PENDING'
      }
    });

    revalidatePath(`/admin/customers/${userId}`);
    revalidatePath('/admin/finance');
    return { success: true };
  } catch (err: any) {
    return { error: err.message || 'Failed to schedule custom payout' };
  }
}

export async function deleteScheduledPayoutAction(payoutId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  try {
    const payout = await prisma.payoutSchedule.findUnique({ where: { id: payoutId } });
    if (!payout) return { error: 'Payout not found' };

    await prisma.payoutSchedule.delete({ where: { id: payoutId } });
    revalidatePath(`/admin/customers/${payout.userId}`);
    revalidatePath('/admin/finance');
    return { success: true };
  } catch (err: any) {
    return { error: err.message || 'Failed to delete payout' };
  }
}

export async function appointSalesAgentAction(userId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing) throw new Error("User not found");

  const { ensureReferralCode } = await import('@/lib/generateReferralCode');
  const referralCode = await ensureReferralCode(existing);

  const user = await prisma.user.update({
    where: { id: userId },
    data: { role: 'sales', referralCode }
  });
  
  const { sendAgentPromotionEmail } = await import('@/lib/email');
  await sendAgentPromotionEmail(user.email, user.firstName, referralCode);
  
  revalidatePath('/admin/customers');
  revalidatePath(`/admin/customers/${userId}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/holdings');
  revalidatePath('/admin/sales');
  return { success: true, referralCode };
}

export async function removeSalesAgentAction(userId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  await prisma.user.update({
    where: { id: userId },
    data: { role: 'customer' }
  });
  revalidatePath('/admin/customers');
  revalidatePath(`/admin/customers/${userId}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/holdings');
  revalidatePath('/admin/sales');
  return { success: true };
}

export async function impersonateUserAction(targetUserId: string) {
  const session = await getSession();
  if (!session || session.role !== 'admin') throw new Error("Unauthorized");

  const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } });
  if (!targetUser) throw new Error("User not found");

  const { createSession } = await import('@/lib/session');
  // Store the original admin ID so they can revert later
  await createSession(targetUser.id, targetUser.role, session.userId as string);
  return { success: true, targetRole: targetUser.role };
}

export async function rolloverAndTopUpAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== 'admin') return { error: 'Unauthorized' };

  const userId = (formData.get('userId') as string) || '';
  const opportunityId = (formData.get('opportunityId') as string) || '';
  const planId = (formData.get('planId') as string) || null;
  const dateAcquiredStr = (formData.get('dateAcquired') as string) || '';
  const bankReferenceRaw = ((formData.get('bankReference') as string) || '').trim();
  const sourceHoldingIdsRaw = (formData.get('sourceHoldingIds') as string) || '[]';
  const walletAmountRaw = parseFloat((formData.get('walletAmount') as string) || '0');
  const freshDepositRaw = parseFloat((formData.get('freshDepositAmount') as string) || '0');
  const unitsRaw = parseFloat((formData.get('units') as string) || '0');
  const triggerCommissionOnFresh =
    formData.get('triggerCommissionOnFresh') === 'on' ||
    formData.get('triggerCommissionOnFresh') === 'true';
  const notifyCustomer =
    formData.get('notifyCustomer') === 'on' ||
    formData.get('notifyCustomer') === 'true';

  if (!userId || !opportunityId) {
    return { error: 'Customer and target opportunity are required.' };
  }

  let sourceHoldingIds: string[] = [];
  try {
    const parsed = JSON.parse(sourceHoldingIdsRaw);
    if (Array.isArray(parsed)) {
      sourceHoldingIds = parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
    }
  } catch {
    return { error: 'Invalid source holdings selection.' };
  }

  const walletAmount = !isNaN(walletAmountRaw) && walletAmountRaw > 0 ? Math.round(walletAmountRaw * 100) / 100 : 0;
  const freshDepositAmount = !isNaN(freshDepositRaw) && freshDepositRaw > 0 ? Math.round(freshDepositRaw * 100) / 100 : 0;

  const [user, opportunity] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.opportunity.findUnique({
      where: { id: opportunityId },
      include: { cohorts: { where: { status: 'OPEN' }, take: 1 } }
    })
  ]);

  if (!user || !opportunity) {
    return { error: 'Customer or target opportunity not found.' };
  }

  if (walletAmount > user.walletBalance + 0.01) {
    return {
      error: `Wallet amount (₦${walletAmount.toLocaleString()}) exceeds customer's available wallet balance (₦${user.walletBalance.toLocaleString()}).`
    };
  }
  const safeWalletAmount = Math.min(walletAmount, user.walletBalance);

  const sourceHoldings = sourceHoldingIds.length > 0
    ? await prisma.holding.findMany({
        where: {
          id: { in: sourceHoldingIds },
          userId,
          status: 'active'
        },
        include: { opportunity: { select: { title: true } } }
      })
    : [];

  if (sourceHoldingIds.length > 0 && sourceHoldings.length !== sourceHoldingIds.length) {
    return {
      error: 'One or more selected source holdings are no longer active. Please refresh and try again.'
    };
  }

  const rolledPrincipal = Math.round(
    sourceHoldings.reduce((sum, h) => sum + (h.totalAmount || 0), 0) * 100
  ) / 100;

  const totalNewPrincipal = Math.round((rolledPrincipal + safeWalletAmount + freshDepositAmount) * 100) / 100;

  if (totalNewPrincipal <= 0) {
    return {
      error: 'Total new capital must be greater than ₦0. Select at least one holding, wallet amount, or fresh deposit.'
    };
  }

  const unitPrice = opportunity.slotPrice || opportunity.price || opportunity.acquisitionPrice || totalNewPrincipal;
  const units =
    !isNaN(unitsRaw) && unitsRaw > 0
      ? Math.round(unitsRaw * 100) / 100
      : Math.round((totalNewPrincipal / unitPrice) * 100) / 100;

  const dateAcquired = dateAcquiredStr ? new Date(dateAcquiredStr) : new Date();
  const activeCohort = opportunity.cohorts.length > 0 ? opportunity.cohorts[0] : null;

  let planData: {
    planId?: string | null;
    planName?: string;
    ratePercent?: number;
    intervalMonths?: number;
    tenorMonths?: number;
  } = {};

  if (opportunity.category === 'farm') {
    planData = await resolveFarmReturnPlan(planId, opportunity.duration);
  }

  const ts = Date.now().toString();
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  const holdingRefCode = `ROLL-${ts.slice(-6)}-${rand}`;
  const cleanBankRef = bankReferenceRaw.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 18);

  const rolloverRef = `INV-R-${ts.slice(-6)}-${rand}`;
  const walletRef = `INV-W-${ts.slice(-6)}-${rand}`;
  const freshRef = cleanBankRef
    ? `INV-TOPUP-${cleanBankRef}-${rand}`
    : `INV-TOPUP-${ts.slice(-6)}-${rand}`;

  try {
    const newHolding = await prisma.$transaction(
      async (tx) => {
        let primaryTxId: string | null = null;

        // 1. Close rolled-over holdings and cancel their remaining pending payouts (preserves all PAID history)
        if (sourceHoldings.length > 0) {
          const idsToClose = sourceHoldings.map(h => h.id);
          await tx.holding.updateMany({
            where: { id: { in: idsToClose }, userId, status: 'active' },
            data: { status: 'completed' }
          });

          await tx.payoutSchedule.updateMany({
            where: { holdingId: { in: idsToClose }, status: 'PENDING' },
            data: { status: 'CANCELLED' }
          });

          const rolloverTx = await tx.transaction.create({
            data: {
              userId,
              type: 'rollover',
              amount: rolledPrincipal,
              status: 'success',
              reference: rolloverRef,
              date: dateAcquired
            }
          });
          primaryTxId = rolloverTx.id;
        }

        // 2. Deduct wallet balance cleanly using INV-W- prefix (excluded from cash-in and not logged as withdrawal)
        if (safeWalletAmount > 0) {
          await tx.user.update({
            where: { id: userId },
            data: { walletBalance: { decrement: safeWalletAmount } }
          });

          const walletTx = await tx.transaction.create({
            data: {
              userId,
              type: 'investment',
              amount: safeWalletAmount,
              status: 'success',
              reference: walletRef,
              date: dateAcquired
            }
          });
          primaryTxId = walletTx.id;
        }

        // 3. Log fresh bank deposit top-up as genuine cash inflow
        if (freshDepositAmount > 0) {
          const freshTx = await tx.transaction.create({
            data: {
              userId,
              type: 'investment',
              amount: freshDepositAmount,
              status: 'success',
              reference: freshRef,
              date: dateAcquired
            }
          });
          primaryTxId = freshTx.id;
        }

        // 4. Create the consolidated new active holding
        const createdHolding = await tx.holding.create({
          data: {
            userId,
            opportunityId,
            cohortId: activeCohort ? activeCohort.id : undefined,
            totalAmount: totalNewPrincipal,
            units,
            dateAcquired,
            status: 'active',
            referenceCode: holdingRefCode,
            transactionId: primaryTxId,
            paymentStatus: 'paid_in_full',
            totalContractPrice: totalNewPrincipal,
            ...planData
          }
        });

        // 5. Update cohort progress if an open cohort exists
        if (activeCohort) {
          await tx.cohort.update({
            where: { id: activeCohort.id },
            data: {
              committedAmount: { increment: totalNewPrincipal },
              fundedUnits: { increment: units },
              availableAmount: { decrement: totalNewPrincipal },
              availableUnits: { decrement: units }
            }
          });
        }

        // 6. Optional in-app notification for customer
        if (notifyCustomer) {
          const parts: string[] = [];
          if (rolledPrincipal > 0) parts.push(`₦${rolledPrincipal.toLocaleString()} rolled capital`);
          if (safeWalletAmount > 0) parts.push(`₦${safeWalletAmount.toLocaleString()} wallet returns`);
          if (freshDepositAmount > 0) parts.push(`₦${freshDepositAmount.toLocaleString()} new deposit`);
          const planSummary = planData.ratePercent
            ? ` on the ${planData.planName || 'Standard'} (${planData.ratePercent}% every ${planData.intervalMonths === 1 ? 'month' : `${planData.intervalMonths} months`}) plan`
            : '';

          await tx.notification.create({
            data: {
              userId,
              type: 'TRANSACTION',
              title: `New Cycle Active: ${opportunity.title}`,
              message: `Your consolidated investment of ₦${totalNewPrincipal.toLocaleString()} (${parts.join(' + ')}) is now active in ${opportunity.title}${planSummary}.`,
              linkUrl: `/dashboard/holdings/${createdHolding.id}`,
              actionText: 'View Schedule'
            }
          });
        }

        return createdHolding;
      },
      { maxWait: 10000, timeout: 20000 }
    );

    // 7. Generate standardized payout schedule for the new holding
    await generatePayoutSchedule(newHolding.id);

    // 8. Trigger sales agent / referral commission strictly on fresh cash inflow
    if (triggerCommissionOnFresh && freshDepositAmount > 0) {
      await triggerReferralBonus(userId, freshDepositAmount, newHolding.id);
    }

    // 9. Send branded rollover confirmation email
    if (notifyCustomer && user.email) {
      try {
        const refreshed = await prisma.holding.findUnique({
          where: { id: newHolding.id },
          select: { maturityDate: true }
        });
        const planLabel = planData.ratePercent
          ? `${planData.planName || 'Standard'} (${planData.ratePercent}% every ${planData.intervalMonths === 1 ? 'month' : `${planData.intervalMonths} months`})`
          : 'Standard';
        const { sendRolloverConfirmationEmail } = await import('@/lib/email');
        await sendRolloverConfirmationEmail(user.email, user.firstName, {
          opportunityTitle: opportunity.title,
          planLabel,
          rolledPrincipal,
          rolledHoldingsCount: sourceHoldings.length,
          walletAmount: safeWalletAmount,
          freshDepositAmount,
          totalNewPrincipal,
          startDate: dateAcquired.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
          maturityDate: refreshed?.maturityDate
            ? new Date(refreshed.maturityDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
            : 'Scheduled',
          holdingId: newHolding.id
        });
      } catch (emailErr) {
        console.error('Failed to send rollover confirmation email:', emailErr);
      }
    }

    const { toCustomerSlug } = await import('@/lib/customerSlug');
    const slug = toCustomerSlug(user);

    revalidatePath('/admin');
    revalidatePath('/admin/customers');
    revalidatePath(`/admin/customers/${userId}`);
    if (slug) revalidatePath(`/admin/customers/${slug}`);
    revalidatePath('/admin/finance');
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/holdings');
    revalidatePath('/dashboard/wallet');

    return {
      success: true,
      holdingId: newHolding.id,
      totalNewPrincipal,
      rolledPrincipal,
      walletAmount: safeWalletAmount,
      freshDepositAmount
    };
  } catch (err: any) {
    console.error('Rollover & top-up failed:', err);
    return { error: err.message || 'Failed to complete rollover and consolidation.' };
  }
}
