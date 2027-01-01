"use server";
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { revalidatePath } from 'next/cache';

export async function updatePersonalInfoAction(formData: FormData) {
  const session = await getSession();
  if (!session) return { error: 'Unauthorized' };

  const firstName = formData.get('firstName') as string;
  const lastName = formData.get('lastName') as string;
  const phoneNumber = formData.get('phoneNumber') as string;
  const homeAddress = formData.get('homeAddress') as string;

  if (!firstName || !lastName) return { error: 'Name is required' };

  try {
    await prisma.user.update({
      where: { id: session.userId as string },
      data: { firstName, lastName, phoneNumber, homeAddress }
    });
    revalidatePath('/dashboard/settings');
    return { success: true };
  } catch (error) {
    return { error: 'Failed to update personal info' };
  }
}

export async function updateBankDetailsAction(formData: FormData) {
  const session = await getSession();
  if (!session) return { error: 'Unauthorized' };

  const bankName = formData.get('bankName') as string;
  const accountNumber = formData.get('accountNumber') as string;
  const accountName = formData.get('accountName') as string;

  if (!bankName || !accountNumber || !accountName) return { error: 'All fields are required' };

  try {
    // 1. Retire old active bank accounts
    await prisma.bankAccount.updateMany({
      where: { 
        userId: session.userId as string,
        status: 'active'
      },
      data: { status: 'retired' }
    });

    // 2. Create the new active bank account
    await prisma.bankAccount.create({
      data: {
        userId: session.userId as string,
        bankName,
        accountNumber,
        accountName,
        status: 'active'
      }
    });

    // 3. Update legacy flat fields for backward compatibility
    await prisma.user.update({
      where: { id: session.userId as string },
      data: { bankName, accountNumber, accountName }
    });

    // 4. In-app confirmation notification for bank update
    await prisma.notification.create({
      data: {
        userId: session.userId as string,
        type: 'SYSTEM',
        title: 'Settlement Bank Account Updated',
        message: `Your withdrawal bank account was updated to ${bankName} (${accountNumber}). All future withdrawal wires will route here.`,
        linkUrl: '/dashboard/wallet',
        actionText: 'View Wallet'
      }
    });

    revalidatePath('/dashboard/settings');
    return { success: true };
  } catch (error) {
    console.error(error);
    return { error: 'Failed to update bank details' };
  }
}

export async function getBankHistoryAction() {
  const session = await getSession();
  if (!session) return { error: 'Unauthorized' };

  try {
    const banks = await prisma.bankAccount.findMany({
      where: { userId: session.userId as string },
      orderBy: { createdAt: 'desc' }
    });
    return { banks };
  } catch (error) {
    return { error: 'Failed to fetch bank history' };
  }
}

export async function updateNextOfKinAction(formData: FormData) {
  const session = await getSession();
  if (!session) return { error: 'Unauthorized' };

  const nextOfKinName = formData.get('nextOfKinName') as string;
  const nextOfKinRelationship = formData.get('nextOfKinRelationship') as string;
  const nextOfKinPhone = formData.get('nextOfKinPhone') as string;
  const nextOfKinEmail = formData.get('nextOfKinEmail') as string;

  try {
    await prisma.user.update({
      where: { id: session.userId as string },
      data: { nextOfKinName, nextOfKinRelationship, nextOfKinPhone, nextOfKinEmail }
    });
    revalidatePath('/dashboard/settings');
    return { success: true };
  } catch (error) {
    return { error: 'Failed to update next of kin' };
  }
}

import { createClient } from '@supabase/supabase-js';

export async function submitKycAction(formData: FormData) {
  const session = await getSession();
  if (!session) return { error: 'Unauthorized' };

  const ninFile = formData.get('ninFile') as File;
  const utilityFile = formData.get('utilityFile') as File;

  if (!ninFile || !utilityFile || ninFile.size === 0 || utilityFile.size === 0) {
    return { error: 'Both documents are required' };
  }

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Upload NIN
    const ninBytes = await ninFile.arrayBuffer();
    const ninFilename = `${Date.now()}-nin-${ninFile.name.replace(/\s+/g, '-')}`;
    const { error: ninErr } = await supabase.storage.from('getlands').upload(`kyc/${ninFilename}`, Buffer.from(ninBytes), { contentType: ninFile.type });
    if (ninErr) throw ninErr;
    const { data: { publicUrl: ninUrl } } = supabase.storage.from('getlands').getPublicUrl(`kyc/${ninFilename}`);

    // Upload Utility
    const utBytes = await utilityFile.arrayBuffer();
    const utFilename = `${Date.now()}-utility-${utilityFile.name.replace(/\s+/g, '-')}`;
    const { error: utErr } = await supabase.storage.from('getlands').upload(`kyc/${utFilename}`, Buffer.from(utBytes), { contentType: utilityFile.type });
    if (utErr) throw utErr;
    const { data: { publicUrl: utUrl } } = supabase.storage.from('getlands').getPublicUrl(`kyc/${utFilename}`);

    await prisma.user.update({
      where: { id: session.userId as string },
      data: {
        kycStatus: 'pending',
        nationalIdUrl: ninUrl,
        utilityBillUrl: utUrl
      }
    });

    // Notify customer
    await prisma.notification.create({
      data: {
        userId: session.userId as string,
        type: 'SYSTEM',
        title: 'KYC Documents Submitted',
        message: 'Your identity verification documents have been received and are currently under compliance review.',
        linkUrl: '/dashboard/settings',
        actionText: 'View Settings'
      }
    });

    // Notify admins of new KYC verification request + email alert
    const [submittingUser, admins] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.userId as string },
        select: { firstName: true, lastName: true, email: true }
      }),
      prisma.user.findMany({
        where: { role: 'admin' },
        select: { id: true, firstName: true, email: true }
      })
    ]);
    const customerLabel = submittingUser
      ? `${submittingUser.firstName} ${submittingUser.lastName}`.trim()
      : 'A customer';

    for (const adm of admins) {
      await prisma.notification.create({
        data: {
          userId: adm.id,
          type: 'SYSTEM',
          title: 'New KYC Submission',
          message: `${customerLabel} submitted identity verification documents for compliance review.`,
          linkUrl: `/admin/customers/${session.userId}`,
          actionText: 'Review KYC'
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
              `New KYC Documents Submitted by ${customerLabel}`,
              `${customerLabel}${submittingUser?.email ? ` (${submittingUser.email})` : ''} uploaded identity and utility bill documents awaiting KYC verification.`,
              `/admin/customers/${session.userId}`,
              'Review KYC'
            ).catch(err => console.error('Admin KYC email error:', err))
          )
      );
    } catch (e) {
      console.error('Failed to send admin KYC email:', e);
    }

    revalidatePath('/dashboard/settings');
    return { success: true };
  } catch (error) {
    console.error("KYC Error:", error);
    return { error: 'Failed to upload documents' };
  }
}
