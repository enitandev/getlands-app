import { checkAdmin } from "@/app/actions/admin";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import ClientAdminNotifications from "./ClientAdminNotifications";

export const dynamic = 'force-dynamic';

export default async function AdminNotificationsPage() {
  await checkAdmin();
  const session = await getSession();
  const adminId = session?.userId as string;

  const [users, adminNotifications] = await Promise.all([
    prisma.user.findMany({
      where: { role: { in: ['customer', 'sales'] } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        kycStatus: true,
        holdings: {
          where: { status: 'active' },
          select: { id: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    }),
    prisma.notification.findMany({
      where: {
        OR: [{ userId: adminId }, { userId: null }]
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    })
  ]);

  return (
    <ClientAdminNotifications
      adminId={adminId}
      users={JSON.parse(JSON.stringify(users))}
      initialNotifications={JSON.parse(JSON.stringify(adminNotifications))}
    />
  );
}
