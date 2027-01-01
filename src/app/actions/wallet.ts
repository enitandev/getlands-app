"use server";

import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { revalidatePath } from "next/cache";

export async function requestWithdrawalAction(formData: FormData) {
  const session = await getSession();
  if (!session?.userId) return { error: "Unauthorized" };

  const amountStr = formData.get("amount") as string;
  const amount = parseFloat(amountStr);

  if (isNaN(amount) || amount <= 0) {
    return { error: "Invalid amount" };
  }

  try {
    // 1. Fetch user to check balance and active bank account
    const user = await prisma.user.findUnique({
      where: { id: session.userId as string },
      include: { bankAccounts: { where: { status: 'active' } } }
    });

    if (!user) return { error: "User not found" };

    if (user.walletBalance < amount) {
      return { error: "Insufficient wallet balance" };
    }

    // Check if they have a bank account to withdraw to
    const activeBank = user.bankAccounts[0];
    if (!activeBank && !user.bankName) {
      return { error: "Please add a verified bank account in Settings first." };
    }

    // Idempotency Guard: prevent duplicate withdrawal within 30 seconds
    const existingPendingWithdrawal = await prisma.transaction.findFirst({
      where: {
        userId: user.id,
        type: 'withdrawal',
        status: 'pending',
        amount,
        date: { gte: new Date(Date.now() - 30 * 1000) }
      }
    });

    if (existingPendingWithdrawal) {
      return { success: true, transaction: existingPendingWithdrawal };
    }

    // 2. Calculate Settlement Fee & Net Amount
    const settings = await prisma.platformSetting.findUnique({ where: { id: 'global' } });
    const feeRate = settings?.processingFee ?? 0;
    const fee = Math.round(((amount * feeRate) / 100) * 100) / 100;
    const netAmount = Math.max(0, amount - fee);

    // 3. Atomically deduct wallet balance (only if balance >= amount) and create pending withdrawal transaction
    const transaction = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          walletBalance: { gte: amount }
        },
        data: {
          walletBalance: { decrement: amount }
        }
      });

      if (updated.count === 0) {
        throw new Error("Insufficient wallet balance");
      }

      return await tx.transaction.create({
        data: {
          userId: user.id,
          type: 'withdrawal',
          amount: amount,
          fee: fee,
          netAmount: netAmount,
          status: 'pending',
          reference: `WDL-${Date.now()}-${Math.floor(Math.random() * 1000)}`
        }
      });
    });

    // 5. Create customer confirmation notification
    const bankName = activeBank?.bankName || user.bankName || undefined;
    const accountNumber = activeBank?.accountNumber || user.accountNumber || undefined;

    await prisma.notification.create({
      data: {
        userId: user.id,
        type: 'TRANSACTION',
        title: 'Withdrawal Request Submitted',
        message: `Your withdrawal request of ₦${amount.toLocaleString()} (Net bank payout: ₦${netAmount.toLocaleString()}) has been received. Bank payouts are processed within 24 to 48 hours after your request.`,
        linkUrl: '/dashboard/wallet',
        actionText: 'View Wallet'
      }
    });

    // 6. Send direct admin notifications + operational email alerts
    const admins = await prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true, firstName: true, email: true }
    });
    for (const adm of admins) {
      await prisma.notification.create({
        data: {
          userId: adm.id,
          type: 'TRANSACTION',
          title: 'New Withdrawal Request',
          message: `${user.firstName} ${user.lastName} requested a withdrawal of ₦${amount.toLocaleString()} (Net wire: ₦${netAmount.toLocaleString()}, Fee: ₦${fee.toLocaleString()}).`,
          linkUrl: '/admin/finance?tab=withdrawals',
          actionText: 'Process Withdrawal'
        }
      });
    }

    try {
      const { sendAdminOperationalAlertEmail } = await import('@/lib/email');
      await Promise.all(
        admins
          .filter(a => a.email)
          .map(adm =>
            sendAdminOperationalAlertEmail(
              adm.email,
              adm.firstName,
              `New Withdrawal Request: ₦${amount.toLocaleString()}`,
              `${user.firstName} ${user.lastName} (${user.email}) requested a bank withdrawal of ₦${amount.toLocaleString()} (Net wire: ₦${netAmount.toLocaleString()}, Fee: ₦${fee.toLocaleString()}). Ref: ${transaction.reference}.`,
              '/admin/finance?tab=withdrawals',
              'Process Withdrawal'
            ).catch(err => console.error('Admin withdrawal email error:', err))
          )
      );
    } catch (admEmailErr) {
      console.error('Failed to send admin withdrawal alert email:', admEmailErr);
    }

    // 7. Send confirmation email to customer
    try {
      const { sendWithdrawalRequestedEmail } = await import('@/lib/email');
      await sendWithdrawalRequestedEmail(
        user.email,
        user.firstName,
        amount,
        netAmount,
        fee,
        transaction.reference || `WDL-${transaction.id.slice(0, 8)}`,
        bankName,
        accountNumber
      );
    } catch (emailErr) {
      console.error("Failed to send withdrawal request confirmation email:", emailErr);
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/wallet");
    revalidatePath("/admin");
    revalidatePath("/admin/finance");

    return { success: true, transaction };
  } catch (error: any) {
    console.error("Withdrawal request error:", error);
    return { error: "Failed to process withdrawal request" };
  }
}
