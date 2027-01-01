"use server";
import { sendWelcomeEmail, sendPasswordResetEmail } from "@/lib/email";
import { prisma } from '@/lib/prisma';
import { createSession, deleteSession, getSession } from '@/lib/session';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import crypto from 'crypto';

export async function loginAction(formData: FormData) {
  const rawEmail = (formData.get('email') as string) || '';
  const email = rawEmail.trim().toLowerCase();
  const password = formData.get('password') as string;

  if (!email || !password) return { error: 'Email and password required' };

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } }
  });
  if (!user || !user.password) return { error: 'Invalid email or password' };

  const bcrypt = require('bcryptjs');
  const isValid = await bcrypt.compare(password, user.password);
  
  if (!isValid) {
    return { error: 'Invalid email or password' };
  }

  await createSession(user.id, user.role);

  if (user.role === 'admin') {
    redirect('/admin');
  } else if (user.role === 'sales') {
    redirect('/agent');
  } else {
    redirect('/dashboard');
  }
}

export async function logoutAction() {
  await deleteSession();
  redirect('/login');
}

export async function registerAction(formData: FormData) {
  const name = ((formData.get('name') as string) || '').trim();
  const email = ((formData.get('email') as string) || '').trim().toLowerCase();
  const password = formData.get('password') as string;

  if (!name || !email || !password) return { error: 'All fields required' };

  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } }
  });
  if (existing) return { error: 'Email already exists' };

  const [firstName, ...lastNameParts] = name.split(' ');
  const lastName = lastNameParts.join(' ') || 'User';

  const requestedRole = formData.get('role') as string;
  let role = 'customer';
  if (requestedRole === 'sales') {
    role = 'sales';
  } else if (email.toLowerCase() === 'getlands.shop@gmail.com') {
    role = 'admin';
  }

  const bcrypt = require('bcryptjs');
  const hashedPassword = await bcrypt.hash(password, 10);

  // Referral Handling
  let referredById = null;
  const cookieStore = await cookies();
  const formRefCode = formData.get('referralCode') as string;
  const refCode = formRefCode || cookieStore.get('ref_code')?.value;
  
  if (refCode) {
    const referrer = await prisma.user.findUnique({ where: { referralCode: refCode.toUpperCase().trim() } });
    if (referrer) {
      referredById = referrer.id;
    } else if (formRefCode) {
      // If they explicitly typed a code and it's invalid, block registration
      return { error: 'Invalid referral code. Please check and try again.' };
    }
  }

  // Generate a unique referral code for the new user
  const prefix = (firstName || 'USR').substring(0, 3).toUpperCase();
  let uniqueCode = '';
  let isUnique = false;
  while (!isUnique) {
    const randomSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    uniqueCode = `${prefix}-${randomSuffix}`;
    const existingCode = await prisma.user.findUnique({ where: { referralCode: uniqueCode } });
    if (!existingCode) isUnique = true;
  }

  const user = await prisma.user.create({
    data: {
      firstName,
      lastName,
      email,
      role,
      password: hashedPassword,
      referralCode: uniqueCode,
      referredById
    }
  });

  // Match prospect & notify referring Sales Agent if they were referred
  if (referredById) {
    const prospect = await prisma.prospect.findFirst({
      where: { 
        agentId: referredById, 
        email: { equals: email, mode: 'insensitive' },
        status: 'PROSPECT'
      }
    });
    if (prospect) {
      await prisma.prospect.update({
        where: { id: prospect.id },
        data: { status: 'REGISTERED', convertedUserId: user.id }
      });
    }

    try {
      await prisma.notification.create({
        data: {
          userId: referredById,
          type: 'UPDATE',
          title: 'New Referred Client Signed Up!',
          message: `${user.firstName} ${user.lastName} (${user.email}) just registered using your referral link. Reach out to guide them through their first acquisition.`,
          linkUrl: `/agent/messages?clientId=${user.id}`,
          actionText: 'Message Client'
        }
      });
    } catch (notifErr) {
      console.error('Failed to notify referrer on signup:', notifErr);
    }
  }

  await createSession(user.id, user.role);
  await sendWelcomeEmail(user.email, user.firstName);

  if (user.role === 'admin') {
    redirect('/admin');
  } else if (user.role === 'sales') {
    redirect('/agent');
  } else {
    redirect('/dashboard');
  }
}

export async function requestPasswordResetAction(formData: FormData) {
  const email = ((formData.get('email') as string) || '').trim().toLowerCase();
  if (!email) return { error: 'Email is required' };

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } }
  });
  if (!user) {
    // For security, do not reveal whether an email exists
    return { success: true };
  }

  // Generate a cryptographically secure token
  const resetToken = crypto.randomBytes(32).toString('hex');
  // Set expiry to 1 hour from now
  const resetExpires = new Date(Date.now() + 3600000);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      resetPasswordToken: resetToken,
      resetPasswordExpires: resetExpires
    }
  });

  await sendPasswordResetEmail(user.email, resetToken);

  return { success: true };
}

export async function resetPasswordAction(formData: FormData) {
  const token = formData.get('token') as string;
  const password = formData.get('password') as string;

  if (!token || !password) return { error: 'Invalid request' };

  const user = await prisma.user.findFirst({
    where: {
      resetPasswordToken: token,
      resetPasswordExpires: { gt: new Date() }
    }
  });

  if (!user) return { error: 'Invalid or expired token' };

  const bcrypt = require('bcryptjs');
  const hashedPassword = await bcrypt.hash(password, 10);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      password: hashedPassword,
      resetPasswordToken: null,
      resetPasswordExpires: null
    }
  });

  return { success: true };
}

export async function revertImpersonationAction() {
  const session = await getSession();
  if (!session || !session.originalAdminId) throw new Error("Not impersonating anyone");

  await createSession(session.originalAdminId as string, 'admin');
  redirect('/admin/customers');
}
