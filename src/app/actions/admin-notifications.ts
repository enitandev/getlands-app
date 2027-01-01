"use server";

import { prisma } from "@/lib/prisma";
import { checkAdmin } from "./admin";
import { revalidatePath } from "next/cache";

export async function broadcastNotificationAction(formData: FormData) {
  await checkAdmin();

  const title = ((formData.get('title') as string) || '').trim();
  const message = ((formData.get('message') as string) || '').trim();
  const type = ((formData.get('type') as string) || 'UPDATE').trim();
  const target = ((formData.get('target') as string) || '').trim();
  const linkUrl = ((formData.get('linkUrl') as string) || '').trim();
  const actionText = ((formData.get('actionText') as string) || '').trim();
  const sendEmail = formData.get('sendEmail') === 'on' || formData.get('sendEmail') === 'true';

  if (!title || !message || !target) {
    return { error: 'Missing required fields' };
  }

  try {
    let recipients: Array<{ id: string; firstName: string; email: string }> = [];

    if (target === 'all') {
      recipients = await prisma.user.findMany({
        where: { role: { in: ['customer', 'sales'] } },
        select: { id: true, firstName: true, email: true }
      });
    } else if (target === 'customers') {
      recipients = await prisma.user.findMany({
        where: { role: 'customer' },
        select: { id: true, firstName: true, email: true }
      });
    } else if (target === 'sales') {
      recipients = await prisma.user.findMany({
        where: { role: 'sales' },
        select: { id: true, firstName: true, email: true }
      });
    } else if (target === 'unverified_kyc') {
      recipients = await prisma.user.findMany({
        where: { role: { in: ['customer', 'sales'] }, kycStatus: { not: 'verified' } },
        select: { id: true, firstName: true, email: true }
      });
    } else if (target === 'active_investors') {
      recipients = await prisma.user.findMany({
        where: {
          role: { in: ['customer', 'sales'] },
          holdings: { some: { status: 'active' } }
        },
        select: { id: true, firstName: true, email: true }
      });
    } else {
      const single = await prisma.user.findUnique({
        where: { id: target },
        select: { id: true, firstName: true, email: true }
      });
      if (single) recipients = [single];
    }

    if (recipients.length === 0) {
      return { error: 'No matching recipients found for the selected audience.' };
    }

    await prisma.notification.createMany({
      data: recipients.map(u => ({
        userId: u.id,
        title,
        message,
        type,
        linkUrl: linkUrl || null,
        actionText: actionText || null
      }))
    });

    let emailsSent = 0;
    if (sendEmail) {
      try {
        const { sendAnnouncementEmailBatch } = await import('@/lib/email');
        const emailType = type === 'MARKETING' ? 'promo' : type === 'SYSTEM' ? 'warning' : 'info';
        const batchRes = await sendAnnouncementEmailBatch({
          recipients: recipients.map(r => ({ email: r.email, firstName: r.firstName })),
          title,
          message,
          type: emailType,
          actionText: actionText || null,
          actionUrl: linkUrl || null
        });
        emailsSent = batchRes.sent || 0;
      } catch (emailErr) {
        console.error('Broadcast email dispatch error:', emailErr);
      }
    }

    revalidatePath('/dashboard', 'layout');
    revalidatePath('/agent', 'layout');
    revalidatePath('/admin/notifications');
    return { success: true, recipientCount: recipients.length, emailsSent };
  } catch (error: any) {
    console.error("Broadcast error:", error);
    return { error: error.message || 'Failed to send broadcast' };
  }
}
