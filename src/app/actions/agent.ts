"use server";
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { resolveFarmReturnPlan } from '@/lib/payouts';

export async function draftPortfolioAction(formData: FormData) {
  const session = await getSession();
  if (!session || !session.userId) throw new Error("Unauthorized");

  const agent = await prisma.user.findUnique({ where: { id: session.userId as string } });
  if (!agent || agent.role !== 'sales') throw new Error("Not a sales agent");

  const clientId = formData.get('clientId') as string;
  const opportunityId = formData.get('opportunityId') as string;
  const planId = formData.get('planId') as string | null;
  const amountStr = formData.get('amount') as string;
  const totalAmount = parseFloat(amountStr);

  if (!clientId || !opportunityId || !totalAmount || isNaN(totalAmount)) {
    throw new Error("Missing required fields");
  }

  // Verify client belongs to agent
  const client = await prisma.user.findUnique({ where: { id: clientId } });
  if (!client || client.referredById !== agent.id) {
    throw new Error("Client does not belong to your network");
  }

  const opp = await prisma.opportunity.findUnique({
    where: { id: opportunityId },
    select: { id: true, category: true, duration: true }
  });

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

  // Generate Reference Code
  const referenceCode = `DRF-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

  // Create linked pending transaction so it also appears in Admin Finance Verifications
  const tx = await prisma.transaction.create({
    data: {
      userId: clientId,
      type: 'investment',
      amount: totalAmount,
      status: 'pending',
      reference: referenceCode
    }
  });

  const holding = await prisma.holding.create({
    data: {
      userId: clientId,
      opportunityId,
      totalAmount,
      units: 1,
      status: 'pending',
      referenceCode,
      transactionId: tx.id,
      ...planData
    }
  });

  // Save optional proof of payment receipt if attached by the sales agent
  const receiptFile = formData.get('receipt') as File | null;
  if (receiptFile && receiptFile.size > 0) {
    const { savePaymentReceipt } = await import('@/lib/receiptStorage');
    await savePaymentReceipt(referenceCode, receiptFile);
  }

  const { revalidatePath } = await import('next/cache');
  revalidatePath('/admin/sales');
  revalidatePath('/admin/finance');

  return { success: true, referenceCode, holdingId: holding.id };
}

export async function signAgentContractAction() {
  const session = await getSession();
  if (!session || !session.userId) throw new Error("Unauthorized");

  await prisma.user.update({
    where: { id: session.userId as string },
    data: { agentContractSignedAt: new Date() }
  });

  const { revalidatePath } = await import('next/cache');
  revalidatePath('/agent');
  return { success: true };
}
