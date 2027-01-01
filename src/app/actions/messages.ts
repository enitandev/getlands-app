"use server";

import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";
import { saveChatAttachment } from "@/lib/chatStorage";

const MESSAGE_EMAIL_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes per thread per recipient

async function shouldSendThrottledMessageEmail(userId: string, linkUrl: string): Promise<boolean> {
  const recent = await prisma.notification.findFirst({
    where: {
      userId,
      type: "MESSAGE",
      linkUrl,
      createdAt: { gte: new Date(Date.now() - MESSAGE_EMAIL_COOLDOWN_MS) }
    },
    select: { id: true }
  });
  return !recent;
}

async function dispatchMessageCore(
  conversationId: string,
  text: string,
  attachment?: { url: string; name: string; type: string } | null
) {
  const session = await getSession();
  if (!session?.userId) return { error: "Unauthorized" };

  const trimmed = (text || "").trim();
  if (!trimmed && !attachment?.url) {
    return { error: "Message or attachment is required" };
  }

  try {
    const senderId = session.userId as string;

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        customer: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
        agent: { select: { id: true, firstName: true, lastName: true, email: true, role: true } }
      }
    });

    if (!conversation) return { error: "Conversation not found" };

    const sender = await prisma.user.findUnique({
      where: { id: senderId },
      select: { id: true, firstName: true, lastName: true, role: true }
    });

    if (!sender) return { error: "User not found" };

    const isCustomer = conversation.customerId === senderId;
    const isAgent = conversation.agentId === senderId;
    const isAdmin = sender.role === "admin";

    if (!isCustomer && !isAgent && !isAdmin) {
      return { error: "You are not a participant in this conversation" };
    }

    const message = await prisma.message.create({
      data: {
        conversationId,
        senderId,
        text: trimmed,
        attachmentUrl: attachment?.url || null,
        attachmentName: attachment?.name || null,
        attachmentType: attachment?.type || null,
        read: false
      }
    });

    // Touch updatedAt and automatically reopen a closed ticket if customer writes back
    await prisma.conversation.update({
      where: { id: conversationId },
      data: {
        updatedAt: new Date(),
        ...(isCustomer && conversation.status === "closed" ? { status: "open" } : {})
      }
    });

    const previewBase = trimmed || (attachment?.name ? `Sent attachment: ${attachment.name}` : "New message");
    const preview = previewBase.length > 80 ? previewBase.substring(0, 80) + "..." : previewBase;
    const senderFullName = `${sender.firstName} ${sender.lastName}`.trim();
    const customerFullName = `${conversation.customer.firstName} ${conversation.customer.lastName}`.trim();

    // Determine recipient(s), deep links, and throttled email alerts
    const emailTargets: Array<{
      email: string;
      firstName: string;
      senderName: string;
      roleLabel: string;
      linkUrl: string;
    }> = [];

    if (conversation.type === "agent_client") {
      if (isCustomer) {
        if (conversation.agentId && conversation.agent) {
          const linkUrl = `/agent/messages?convId=${conversation.id}`;
          const sendEmailNow = await shouldSendThrottledMessageEmail(conversation.agentId, linkUrl);
          await prisma.notification.create({
            data: {
              userId: conversation.agentId,
              title: `New message from ${customerFullName}`,
              message: preview,
              type: "MESSAGE",
              linkUrl,
              actionText: "Reply"
            }
          });
          if (sendEmailNow && conversation.agent.email) {
            emailTargets.push({
              email: conversation.agent.email,
              firstName: conversation.agent.firstName,
              senderName: customerFullName,
              roleLabel: "Referred Client",
              linkUrl
            });
          }
        }
      } else {
        const customerLink =
          conversation.customer.role === "sales"
            ? `/agent/messages?convId=${conversation.id}`
            : `/dashboard/messages?convId=${conversation.id}`;
        const sendEmailNow = await shouldSendThrottledMessageEmail(conversation.customerId, customerLink);
        await prisma.notification.create({
          data: {
            userId: conversation.customerId,
            title: `Message from ${senderFullName} (Property Advisor)`,
            message: preview,
            type: "MESSAGE",
            linkUrl: customerLink,
            actionText: "Reply"
          }
        });
        if (sendEmailNow && conversation.customer.email) {
          emailTargets.push({
            email: conversation.customer.email,
            firstName: conversation.customer.firstName,
            senderName: senderFullName,
            roleLabel: "Property Advisor",
            linkUrl: customerLink
          });
        }
      }
    } else {
      // Support Conversation
      if (isCustomer) {
        const adminLink = `/admin/messages?convId=${conversation.id}`;
        if (conversation.agentId && conversation.agent) {
          const sendEmailNow = await shouldSendThrottledMessageEmail(conversation.agentId, adminLink);
          await prisma.notification.create({
            data: {
              userId: conversation.agentId,
              title: `Support query from ${customerFullName}`,
              message: preview,
              type: "MESSAGE",
              linkUrl: adminLink,
              actionText: "Open Desk"
            }
          });
          if (sendEmailNow && conversation.agent.email) {
            emailTargets.push({
              email: conversation.agent.email,
              firstName: conversation.agent.firstName,
              senderName: customerFullName,
              roleLabel: conversation.customer.role === "sales" ? "Sales Agent" : "Customer",
              linkUrl: adminLink
            });
          }
        } else {
          const admins = await prisma.user.findMany({
            where: { role: "admin" },
            select: { id: true, firstName: true, email: true }
          });
          for (const adm of admins) {
            const sendEmailNow = await shouldSendThrottledMessageEmail(adm.id, adminLink);
            await prisma.notification.create({
              data: {
                userId: adm.id,
                title: `Support query from ${customerFullName}`,
                message: preview,
                type: "MESSAGE",
                linkUrl: adminLink,
                actionText: "Reply"
              }
            });
            if (sendEmailNow && adm.email) {
              emailTargets.push({
                email: adm.email,
                firstName: adm.firstName,
                senderName: customerFullName,
                roleLabel: conversation.customer.role === "sales" ? "Sales Agent" : "Customer",
                linkUrl: adminLink
              });
            }
          }
        }
      } else {
        // Admin or assigned rep replied back to customer or sales agent
        const recipientLink =
          conversation.customer.role === "sales"
            ? `/agent/messages?convId=${conversation.id}`
            : `/dashboard/messages?convId=${conversation.id}`;
        const sendEmailNow = await shouldSendThrottledMessageEmail(conversation.customerId, recipientLink);
        await prisma.notification.create({
          data: {
            userId: conversation.customerId,
            title: "New message from Getlands Support",
            message: preview,
            type: "MESSAGE",
            linkUrl: recipientLink,
            actionText: "Reply"
          }
        });
        if (sendEmailNow && conversation.customer.email) {
          emailTargets.push({
            email: conversation.customer.email,
            firstName: conversation.customer.firstName,
            senderName: "Getlands Support",
            roleLabel: "Support Desk",
            linkUrl: recipientLink
          });
        }
      }
    }

    // Dispatch throttled email alerts cleanly without blocking message delivery
    if (emailTargets.length > 0) {
      try {
        const { sendNewMessageEmail } = await import("@/lib/email");
        await Promise.all(
          emailTargets.map(target =>
            sendNewMessageEmail(
              target.email,
              target.firstName,
              target.senderName,
              target.roleLabel,
              trimmed,
              target.linkUrl,
              Boolean(attachment?.url)
            ).catch(err => console.error("New message email error:", err))
          )
        );
      } catch (emailErr) {
        console.error("Failed to dispatch message alert email:", emailErr);
      }
    }

    revalidatePath("/dashboard/messages");
    revalidatePath("/agent/messages");
    revalidatePath("/admin/messages");

    return { success: true, message };
  } catch (error: any) {
    console.error("Send message error:", error);
    return { error: "Failed to send message" };
  }
}

/**
 * Send a plain text message within an existing conversation.
 */
export async function sendMessageAction(conversationId: string, text: string) {
  return await dispatchMessageCore(conversationId, text, null);
}

/**
 * Send a message with an optional image or PDF attachment (FormData).
 */
export async function sendMessageWithAttachmentAction(formData: FormData) {
  const conversationId = (formData.get("conversationId") as string) || "";
  const text = (formData.get("text") as string) || "";
  const file = formData.get("attachment") as File | null;

  if (!conversationId) return { error: "Missing conversation ID" };

  let attachment: { url: string; name: string; type: string } | null = null;
  if (file && file.size > 0) {
    const uploaded = await saveChatAttachment(conversationId, file);
    if (uploaded.error || !uploaded.url) {
      return { error: uploaded.error || "Failed to upload attachment" };
    }
    attachment = {
      url: uploaded.url,
      name: uploaded.name || file.name,
      type: uploaded.type || file.type
    };
  }

  return await dispatchMessageCore(conversationId, text, attachment);
}

/**
 * Admin: proactively start or open a Support conversation with any customer or sales agent.
 */
export async function adminStartConversationAction(targetUserId: string) {
  const session = await getSession();
  if (!session?.userId || session.role !== "admin") return { error: "Unauthorized" };
  if (!targetUserId) return { error: "Target user is required" };

  try {
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, role: true }
    });
    if (!targetUser) return { error: "User not found" };

    let conv = await prisma.conversation.findFirst({
      where: {
        customerId: targetUserId,
        type: "support"
      },
      include: {
        customer: {
          select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, role: true }
        },
        agent: { select: { id: true, firstName: true, lastName: true } },
        messages: { orderBy: { createdAt: "asc" } }
      }
    });

    if (!conv) {
      conv = await prisma.conversation.create({
        data: {
          customerId: targetUserId,
          type: "support",
          status: "open"
        },
        include: {
          customer: {
            select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, role: true }
          },
          agent: { select: { id: true, firstName: true, lastName: true } },
          messages: { orderBy: { createdAt: "asc" } }
        }
      });
    } else if (conv.status === "closed") {
      conv = await prisma.conversation.update({
        where: { id: conv.id },
        data: { status: "open" },
        include: {
          customer: {
            select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, role: true }
          },
          agent: { select: { id: true, firstName: true, lastName: true } },
          messages: { orderBy: { createdAt: "asc" } }
        }
      });
    }

    revalidatePath("/admin/messages");
    return { success: true, conversation: conv };
  } catch (error) {
    console.error("adminStartConversationAction error:", error);
    return { error: "Failed to start conversation" };
  }
}

/**
 * Admin: resolve (close) or reopen a support conversation ticket.
 */
export async function updateConversationStatusAction(conversationId: string, status: "open" | "closed") {
  const session = await getSession();
  if (!session?.userId || session.role !== "admin") return { error: "Unauthorized" };

  try {
    const conv = await prisma.conversation.update({
      where: { id: conversationId },
      data: { status }
    });
    revalidatePath("/admin/messages");
    return { success: true, conversation: conv };
  } catch (error) {
    console.error("updateConversationStatusAction error:", error);
    return { error: "Failed to update conversation status" };
  }
}

/**
 * Get or create a conversation thread for the logged-in user.
 * Supports both 'support' (Getlands Helpdesk) and 'agent_client' (Client <-> Sales Agent).
 */
export async function getOrCreateConversation(type: "support" | "agent_client" = "support", targetUserId?: string) {
  const session = await getSession();
  if (!session?.userId) return { error: "Unauthorized" };

  try {
    const currentUserId = session.userId as string;
    const currentUser = await prisma.user.findUnique({
      where: { id: currentUserId },
      select: { id: true, role: true, referredById: true }
    });

    if (!currentUser) return { error: "User not found" };

    if (type === "support") {
      let conv = await prisma.conversation.findFirst({
        where: {
          customerId: currentUserId,
          type: "support"
        },
        include: {
          agent: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } }
        }
      });

      if (!conv) {
        conv = await prisma.conversation.create({
          data: {
            customerId: currentUserId,
            type: "support",
            status: "open"
          },
          include: {
            agent: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } }
          }
        });
      }

      return { success: true, conversation: conv };
    }

    if (type === "agent_client") {
      if (targetUserId) {
        const client = await prisma.user.findUnique({
          where: { id: targetUserId },
          select: { id: true, firstName: true, lastName: true, referredById: true }
        });

        if (!client) return { error: "Client not found" };

        // Enforce that sales agents can only message their own referred clients
        if (currentUser.role !== "admin" && client.referredById !== currentUserId) {
          return { error: "You can only start direct chats with clients in your network." };
        }

        let conv = await prisma.conversation.findFirst({
          where: {
            customerId: targetUserId,
            agentId: currentUserId,
            type: "agent_client"
          },
          include: {
            customer: { select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, avatarUrl: true } },
            agent: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
            messages: { orderBy: { createdAt: "asc" } }
          }
        });

        if (!conv) {
          conv = await prisma.conversation.create({
            data: {
              customerId: targetUserId,
              agentId: currentUserId,
              type: "agent_client",
              status: "open"
            },
            include: {
              customer: { select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true, avatarUrl: true } },
              agent: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
              messages: { orderBy: { createdAt: "asc" } }
            }
          });
        }

        return { success: true, conversation: conv };
      }

      if (!currentUser.referredById) {
        return { error: "You do not have an assigned property advisor yet." };
      }

      let conv = await prisma.conversation.findFirst({
        where: {
          customerId: currentUserId,
          agentId: currentUser.referredById,
          type: "agent_client"
        },
        include: {
          agent: { select: { id: true, firstName: true, lastName: true, phoneNumber: true, email: true, avatarUrl: true } }
        }
      });

      if (!conv) {
        conv = await prisma.conversation.create({
          data: {
            customerId: currentUserId,
            agentId: currentUser.referredById,
            type: "agent_client",
            status: "open"
          },
          include: {
            agent: { select: { id: true, firstName: true, lastName: true, phoneNumber: true, email: true, avatarUrl: true } }
          }
        });
      }

      return { success: true, conversation: conv };
    }

    return { error: "Invalid conversation type" };
  } catch (error: any) {
    console.error("getOrCreateConversation error:", error);
    return { error: "Failed to load conversation" };
  }
}

export async function startConversationAction() {
  return await getOrCreateConversation("support");
}

export async function assignAgentAction(conversationId: string, agentId: string) {
  const session = await getSession();
  if (!session?.userId || session.role !== "admin") return { error: "Unauthorized" };

  try {
    const conv = await prisma.conversation.update({
      where: { id: conversationId },
      data: { agentId: agentId || null }
    });

    revalidatePath("/admin/messages");
    return { success: true, conversation: conv };
  } catch (error: any) {
    return { error: "Failed to assign agent" };
  }
}

/**
 * Get total unread message count for the current user across all relevant conversations.
 * Admins only see unread counts for Support conversations (never private agent-client chats).
 */
export async function getUnreadMessageCount(): Promise<number> {
  noStore();
  const session = await getSession();
  if (!session?.userId) return 0;

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.userId as string },
      select: { id: true, role: true }
    });
    if (!user) return 0;

    if (user.role === "admin") {
      return await prisma.message.count({
        where: {
          read: false,
          senderId: { not: user.id },
          conversation: { type: "support" }
        }
      });
    }

    if (user.role === "sales") {
      return await prisma.message.count({
        where: {
          read: false,
          senderId: { not: user.id },
          conversation: {
            OR: [{ agentId: user.id }, { customerId: user.id }]
          }
        }
      });
    }

    return await prisma.message.count({
      where: {
        read: false,
        senderId: { not: user.id },
        conversation: { customerId: user.id }
      }
    });
  } catch (error) {
    console.error("getUnreadMessageCount error:", error);
    return 0;
  }
}

/**
 * Mark all messages in a conversation as read by the current user (with strict participant check).
 */
export async function markMessagesAsRead(conversationId: string) {
  const session = await getSession();
  if (!session?.userId) return { success: false };

  try {
    const userId = session.userId as string;
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { customerId: true, agentId: true }
    });

    if (!conv) return { success: false };

    const isAllowed =
      session.role === "admin" ||
      conv.customerId === userId ||
      conv.agentId === userId;

    if (!isAllowed) return { success: false };

    await prisma.message.updateMany({
      where: {
        conversationId,
        senderId: { not: userId },
        read: false
      },
      data: { read: true }
    });
    return { success: true };
  } catch (error) {
    return { success: false };
  }
}

export async function getAgentMessagingData() {
  noStore();
  const session = await getSession();
  if (!session?.userId) return null;

  try {
    const agentId = session.userId as string;

    const conversations = await prisma.conversation.findMany({
      where: {
        OR: [
          { agentId: agentId },
          { customerId: agentId, type: "support" }
        ]
      },
      include: {
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            avatarUrl: true,
            createdAt: true,
            holdings: { select: { units: true } }
          }
        },
        agent: {
          select: { id: true, firstName: true, lastName: true, avatarUrl: true }
        },
        messages: {
          orderBy: { createdAt: "asc" }
        }
      },
      orderBy: { updatedAt: "desc" }
    });

    const referredClients = await prisma.user.findMany({
      where: { referredById: agentId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phoneNumber: true,
        avatarUrl: true,
        createdAt: true,
        holdings: { select: { units: true } }
      },
      orderBy: { createdAt: "desc" }
    });

    return {
      conversations,
      referredClients
    };
  } catch (error) {
    console.error("getAgentMessagingData error:", error);
    return null;
  }
}
