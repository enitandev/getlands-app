"use client";
import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  sendMessageWithAttachmentAction,
  assignAgentAction,
  markMessagesAsRead,
  adminStartConversationAction,
  updateConversationStatusAction
} from '@/app/actions/messages';
import { getCustomerProfileUrl } from '@/lib/customerSlug';
import { toast } from '@/components/ui/Toast';

type InboxFilter = 'support' | 'unread' | 'closed' | 'all';

export default function ClientAdminMessages({
  admin,
  conversations,
  agents,
  allUsers = [],
  initialActiveChatId
}: {
  admin: any;
  conversations: any[];
  agents: any[];
  allUsers?: any[];
  initialActiveChatId?: string;
}) {
  const [localConversations, setLocalConversations] = useState<any[]>(conversations);
  const [activeChatId, setActiveChatId] = useState<string | null>(() => {
    if (initialActiveChatId && conversations.some(c => c.id === initialActiveChatId)) {
      return initialActiveChatId;
    }
    return conversations[0]?.id || null;
  });
  const [mobileShowChat, setMobileShowChat] = useState<boolean>(Boolean(initialActiveChatId));
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('support');
  const [searchQuery, setSearchQuery] = useState('');
  const [input, setInput] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [isNewChatModalOpen, setIsNewChatModalOpen] = useState(false);
  const [newChatSearch, setNewChatSearch] = useState('');
  const [isStartingChat, setIsStartingChat] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeConv = localConversations.find(c => c.id === activeChatId) || null;
  const activeMessageCount = activeConv?.messages?.length || 0;
  const activeUnreadCount = activeConv
    ? (activeConv.messages || []).filter((m: any) => !m.read && m.senderId !== admin.id).length
    : 0;

  // Scroll to bottom when active chat changes or gets a new message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeChatId, activeMessageCount]);

  // Mark messages read ONLY when there are unread incoming messages in active conversation
  useEffect(() => {
    if (!activeChatId || activeUnreadCount === 0) return;

    markMessagesAsRead(activeChatId).then(res => {
      if (res?.success) {
        setLocalConversations(prev =>
          prev.map(c =>
            c.id === activeChatId
              ? {
                  ...c,
                  messages: (c.messages || []).map((m: any) =>
                    m.senderId !== admin.id ? { ...m, read: true } : m
                  )
                }
              : c
          )
        );
      }
    });
  }, [activeChatId, activeUnreadCount, admin.id]);

  // Single-call visibility-aware live inbox polling (discovers new threads + new messages)
  useEffect(() => {
    let isMounted = true;

    const syncInbox = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const { getInboxSnapshot } = await import('@/app/actions/polling');
        const snapshot = await getInboxSnapshot('admin');
        if (snapshot && isMounted) {
          setLocalConversations(prev => {
            // Preserve any optimistic temp message currently being uploaded
            const tempMsgsByConv = new Map<string, any[]>();
            for (const c of prev) {
              const temps = (c.messages || []).filter((m: any) => String(m.id).startsWith('temp-'));
              if (temps.length > 0) tempMsgsByConv.set(c.id, temps);
            }
            return snapshot.map((c: any) => {
              const temps = tempMsgsByConv.get(c.id);
              return temps ? { ...c, messages: [...(c.messages || []), ...temps] } : c;
            });
          });
        }
      } catch (err) {
        console.error('Admin inbox sync error:', err);
      }
    };

    const intervalId = setInterval(syncInbox, 5000);
    const onVisibility = () => {
      if (!document.hidden) syncInbox();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const handleSelectConversation = (convId: string) => {
    setActiveChatId(convId);
    setMobileShowChat(true);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast('Attachment must be under 10MB', 'error');
      e.target.value = '';
      return;
    }
    setPendingFile(file);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!input.trim() && !pendingFile) || !activeConv || isSending) return;

    const textToSend = input.trim();
    const fileToSend = pendingFile;
    const tempId = `temp-${Date.now()}`;
    const optimisticMsg = {
      id: tempId,
      text: textToSend,
      senderId: admin.id,
      conversationId: activeConv.id,
      attachmentUrl: fileToSend ? URL.createObjectURL(fileToSend) : null,
      attachmentName: fileToSend ? fileToSend.name : null,
      attachmentType: fileToSend ? fileToSend.type : null,
      createdAt: new Date().toISOString(),
      read: false
    };

    setLocalConversations(prev =>
      prev.map(conv =>
        conv.id === activeConv.id
          ? {
              ...conv,
              updatedAt: new Date().toISOString(),
              messages: [...(conv.messages || []), optimisticMsg]
            }
          : conv
      )
    );
    setInput('');
    setPendingFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setIsSending(true);

    try {
      const fd = new FormData();
      fd.set('conversationId', activeConv.id);
      fd.set('text', textToSend);
      if (fileToSend) fd.set('attachment', fileToSend);

      const res = await sendMessageWithAttachmentAction(fd);
      if (res?.success && res.message) {
        setLocalConversations(prev =>
          prev.map(conv =>
            conv.id === activeConv.id
              ? {
                  ...conv,
                  messages: conv.messages.map((m: any) => (m.id === tempId ? res.message : m))
                }
              : conv
          )
        );
      } else {
        throw new Error(res?.error || 'Failed to send message');
      }
    } catch (err: any) {
      toast(err?.message || 'Failed to send message. Please try again.', 'error');
      // Rollback optimistic bubble and restore text
      setLocalConversations(prev =>
        prev.map(conv =>
          conv.id === activeConv.id
            ? { ...conv, messages: conv.messages.filter((m: any) => m.id !== tempId) }
            : conv
        )
      );
      setInput(textToSend);
    } finally {
      setIsSending(false);
    }
  };

  const handleAssign = async (agentId: string) => {
    if (!activeConv) return;
    const res = await assignAgentAction(activeConv.id, agentId);
    if (res?.success) {
      const assignedAgent = agents.find(a => a.id === agentId) || null;
      setLocalConversations(prev =>
        prev.map(c => (c.id === activeConv.id ? { ...c, agentId: agentId || null, agent: assignedAgent } : c))
      );
      toast(agentId ? 'Conversation assigned!' : 'Assignment cleared', 'success');
    } else {
      toast(res?.error || 'Failed to assign agent', 'error');
    }
    setIsAssignModalOpen(false);
  };

  const handleToggleTicketStatus = async () => {
    if (!activeConv) return;
    const nextStatus: 'open' | 'closed' = activeConv.status === 'closed' ? 'open' : 'closed';
    const res = await updateConversationStatusAction(activeConv.id, nextStatus);
    if (res?.success) {
      setLocalConversations(prev =>
        prev.map(c => (c.id === activeConv.id ? { ...c, status: nextStatus } : c))
      );
      toast(nextStatus === 'closed' ? 'Ticket marked resolved' : 'Ticket reopened', 'success');
    } else {
      toast(res?.error || 'Failed to update status', 'error');
    }
  };

  const handleStartChatWithUser = async (targetUserId: string) => {
    setIsStartingChat(true);
    try {
      const res = await adminStartConversationAction(targetUserId);
      if (res?.success && res.conversation) {
        const conv = res.conversation;
        setLocalConversations(prev => {
          const exists = prev.some(c => c.id === conv.id);
          return exists
            ? prev.map(c => (c.id === conv.id ? conv : c))
            : [conv, ...prev];
        });
        setActiveChatId(conv.id);
        setMobileShowChat(true);
        setIsNewChatModalOpen(false);
        setNewChatSearch('');
      } else {
        toast(res?.error || 'Failed to start conversation', 'error');
      }
    } finally {
      setIsStartingChat(false);
    }
  };

  const filteredConversations = localConversations.filter(chat => {
    const unread = (chat.messages || []).filter((m: any) => !m.read && m.senderId !== admin.id).length;
    if (inboxFilter === 'support' && (chat.type !== 'support' || chat.status === 'closed')) return false;
    if (inboxFilter === 'unread' && unread === 0) return false;
    if (inboxFilter === 'closed' && chat.status !== 'closed') return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const name = `${chat.customer?.firstName || ''} ${chat.customer?.lastName || ''}`.toLowerCase();
      const email = (chat.customer?.email || '').toLowerCase();
      const phone = (chat.customer?.phoneNumber || '').toLowerCase();
      const lastText = (chat.messages?.[chat.messages.length - 1]?.text || '').toLowerCase();
      return name.includes(q) || email.includes(q) || phone.includes(q) || lastText.includes(q);
    }
    return true;
  });

  const filteredNewChatUsers = allUsers.filter(u => {
    if (!newChatSearch.trim()) return true;
    const q = newChatSearch.toLowerCase();
    return (
      `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q)
    );
  });

  const supportOpenCount = localConversations.filter(c => c.type === 'support' && c.status !== 'closed').length;
  const totalUnreadThreads = localConversations.filter(
    c => (c.messages || []).some((m: any) => !m.read && m.senderId !== admin.id)
  ).length;

  return (
    <div className="flex h-full bg-white relative">
      {/* Left Pane: Inbox List */}
      <div
        className={`${
          mobileShowChat ? 'hidden lg:flex' : 'flex'
        } w-full lg:w-[360px] border-r border-black/5 flex-col shrink-0 h-full`}
      >
        <div className="p-[18px_20px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
          <h2 className="font-manrope text-[18px] font-bold text-ink tracking-[-0.03em]">Support Desk</h2>
          <button
            type="button"
            onClick={() => setIsNewChatModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-[12px] py-[6px] bg-[#008b45] hover:bg-[#007339] text-white text-[12px] font-bold rounded-full transition-colors shadow-xs"
          >
            + New Chat
          </button>
        </div>

        {/* Search & Filters */}
        <div className="p-[12px_15px] border-b border-black/5 bg-[#fcfdfc] space-y-2.5">
          <div className="relative">
            <svg className="absolute left-[12px] top-[10px] text-[#a1aba6]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search name, email, or message..."
              className="w-full h-[36px] bg-[#eef3ef] rounded-full pl-[36px] pr-[15px] outline-none text-[13px] border border-transparent focus:border-[#008b45]"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
            {([
              { id: 'support', label: `Open (${supportOpenCount})` },
              { id: 'unread', label: `Unread (${totalUnreadThreads})` },
              { id: 'closed', label: 'Resolved' },
              { id: 'all', label: 'All' }
            ] as const).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setInboxFilter(tab.id)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap transition-colors ${
                  inboxFilter === tab.id
                    ? 'bg-[#182a20] text-white'
                    : 'bg-white border border-black/10 text-[#68736d] hover:text-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {filteredConversations.length === 0 ? (
            <div className="p-8 text-center text-[#68736d] text-[13px]">
              No conversations matching this view.
            </div>
          ) : (
            filteredConversations.map(chat => {
              const lastMsg = chat.messages?.[chat.messages.length - 1];
              const unread = (chat.messages || []).filter((m: any) => !m.read && m.senderId !== admin.id).length;
              const isAgentUser = chat.customer?.role === 'sales';

              return (
                <div
                  key={chat.id}
                  onClick={() => handleSelectConversation(chat.id)}
                  className={`p-[14px_18px] cursor-pointer flex items-center gap-[12px] border-b border-black/5 transition-colors ${
                    activeChatId === chat.id ? 'bg-[#eef3ef]/60' : 'hover:bg-[#fcfdfc]'
                  }`}
                >
                  <div className="w-[42px] h-[42px] rounded-full bg-[#f7f9f7] flex items-center justify-center text-[#008b45] font-bold text-[15px] shrink-0 border border-black/5">
                    {chat.customer?.firstName?.charAt(0) || 'U'}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-baseline gap-2 mb-[3px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <strong className={`block text-[13.5px] truncate ${unread > 0 ? 'text-ink font-extrabold' : 'text-[#333]'}`}>
                          {chat.customer?.firstName} {chat.customer?.lastName}
                        </strong>
                        {isAgentUser && (
                          <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-bold uppercase shrink-0">
                            Agent
                          </span>
                        )}
                        {chat.type === 'agent_client' && (
                          <span className="px-1.5 py-0.2 rounded bg-blue-50 text-blue-700 text-[9px] font-bold uppercase shrink-0">
                            Advisor Chat
                          </span>
                        )}
                      </div>
                      <span className={`text-[10px] whitespace-nowrap ${unread > 0 ? 'text-[#008b45] font-bold' : 'text-[#a1aba6]'}`}>
                        {lastMsg ? new Date(lastMsg.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-[8px]">
                      <span className={`text-[12px] truncate ${unread > 0 ? 'text-ink font-bold' : 'text-[#68736d]'}`}>
                        {lastMsg
                          ? lastMsg.text || (lastMsg.attachmentName ? `📎 ${lastMsg.attachmentName}` : 'Attachment')
                          : 'New conversation'}
                      </span>
                      {unread > 0 ? (
                        <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#e53935] text-white flex items-center justify-center text-[10px] font-bold shrink-0">
                          {unread}
                        </span>
                      ) : chat.status === 'closed' ? (
                        <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 text-[9px] font-bold uppercase shrink-0">
                          Resolved
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Active Chat (Responsive on mobile + desktop) */}
      {activeConv ? (
        <div
          className={`${
            mobileShowChat ? 'flex' : 'hidden lg:flex'
          } flex-col flex-1 bg-[#fcfdfc] min-w-0 h-full`}
        >
          {/* Chat Header */}
          <div className="min-h-[70px] border-b border-black/5 flex items-center justify-between gap-3 px-[16px] lg:px-[24px] py-[10px] shrink-0 bg-white flex-wrap">
            <div className="flex items-center gap-[12px] min-w-0">
              <button
                type="button"
                onClick={() => setMobileShowChat(false)}
                className="lg:hidden w-[34px] h-[34px] rounded-full bg-[#f4f7f5] flex items-center justify-center text-ink shrink-0"
                aria-label="Back to inbox"
              >
                &larr;
              </button>
              <div className="w-[38px] h-[38px] rounded-full bg-[#eef3ef] flex items-center justify-center text-[#008b45] font-bold text-[14px] shrink-0">
                {activeConv.customer?.firstName?.charAt(0) || 'U'}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Link
                    href={getCustomerProfileUrl(activeConv.customer)}
                    className="text-[15px] font-bold text-ink font-manrope hover:text-[#008b45] hover:underline truncate"
                  >
                    {activeConv.customer?.firstName} {activeConv.customer?.lastName}
                  </Link>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    activeConv.status === 'closed'
                      ? 'bg-gray-100 text-gray-600'
                      : 'bg-[#ecfdf5] text-[#065f46]'
                  }`}>
                    {activeConv.status === 'closed' ? 'Resolved' : 'Open'}
                  </span>
                </div>
                <div className="text-[11px] text-[#68736d] truncate">
                  {activeConv.customer?.email}
                  {activeConv.agentId && (
                    <span className="text-[#008b45] font-bold ml-2">
                      • Assigned: {agents.find(a => a.id === activeConv.agentId)?.firstName || 'Rep'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-[8px] flex-wrap">
              <Link
                href={getCustomerProfileUrl(activeConv.customer)}
                className="px-[12px] py-[6px] bg-[#f4f7f5] text-ink text-[11px] font-bold rounded-full hover:bg-[#eef3ef] transition-colors"
              >
                Profile ↗
              </Link>
              {activeConv.customer?.phoneNumber && (
                <a
                  href={`https://wa.me/${activeConv.customer.phoneNumber.replace(/[^0-9]/g, '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-[12px] py-[6px] bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold rounded-full hover:bg-emerald-100 transition-colors"
                >
                  WhatsApp
                </a>
              )}
              <button
                type="button"
                onClick={() => setIsAssignModalOpen(true)}
                className="px-[12px] py-[6px] bg-white border border-black/10 text-[#008b45] text-[11px] font-bold rounded-full hover:bg-[#eef3ef] transition-colors"
              >
                Assign
              </button>
              <button
                type="button"
                onClick={handleToggleTicketStatus}
                className={`px-[12px] py-[6px] text-[11px] font-bold rounded-full transition-colors ${
                  activeConv.status === 'closed'
                    ? 'bg-[#008b45] text-white hover:bg-[#007339]'
                    : 'bg-white border border-black/10 text-[#4a554f] hover:bg-gray-100'
                }`}
              >
                {activeConv.status === 'closed' ? 'Reopen' : 'Mark Resolved'}
              </button>
            </div>
          </div>

          {/* Chat Messages Area */}
          <div className="flex-1 overflow-y-auto p-[20px] lg:p-[28px] space-y-[16px]">
            {(activeConv.messages || []).length === 0 ? (
              <div className="text-center py-12 text-[#68736d] text-[13px]">
                No messages yet. Send the first reply below.
              </div>
            ) : (
              (activeConv.messages || []).map((msg: any) => {
                const isMe = msg.senderId === admin.id;
                const isImageAttachment = msg.attachmentUrl && msg.attachmentType?.startsWith('image/');
                return (
                  <div key={msg.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[82%] sm:max-w-[70%] flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`p-[14px] rounded-[18px] text-[14px] leading-[1.55] shadow-xs whitespace-pre-wrap space-y-2 ${
                          isMe
                            ? 'bg-[#008b45] text-white rounded-tr-[4px]'
                            : 'bg-white border border-black/5 text-ink rounded-tl-[4px]'
                        }`}
                      >
                        {msg.attachmentUrl && (
                          isImageAttachment ? (
                            <a href={msg.attachmentUrl} target="_blank" rel="noreferrer" className="block">
                              <img
                                src={msg.attachmentUrl}
                                alt={msg.attachmentName || 'Attachment'}
                                className="max-w-[260px] max-h-[220px] rounded-[10px] object-cover border border-black/10"
                              />
                            </a>
                          ) : (
                            <a
                              href={msg.attachmentUrl}
                              target="_blank"
                              rel="noreferrer"
                              className={`inline-flex items-center gap-2 px-3 py-2 rounded-[10px] text-[12px] font-bold underline ${
                                isMe ? 'bg-white/15 text-white' : 'bg-[#f4f7f5] text-[#008b45]'
                              }`}
                            >
                              📎 {msg.attachmentName || 'Download Attachment'}
                            </a>
                          )
                        )}
                        {msg.text && <div>{msg.text}</div>}
                      </div>
                      <span className="text-[10px] text-[#7a847f] mt-[4px] mx-[5px]">
                        {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {isMe ? (msg.read ? ' • Read' : ' • Sent') : ''}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Pending Attachment Chip */}
          {pendingFile && (
            <div className="px-[20px] py-[8px] bg-[#f4f7f5] border-t border-black/5 flex items-center justify-between text-[12px]">
              <span className="font-bold text-[#182a20] truncate">📎 {pendingFile.name}</span>
              <button
                type="button"
                onClick={() => {
                  setPendingFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="text-red-600 font-bold hover:underline ml-3"
              >
                Remove
              </button>
            </div>
          )}

          {/* Chat Input Area */}
          <div className="p-[14px_18px] bg-white border-t border-black/5 shrink-0">
            <form className="flex items-center gap-[10px]" onSubmit={handleSend}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-[44px] h-[44px] rounded-full bg-[#f4f7f5] hover:bg-[#eef3ef] text-[#4a554f] hover:text-[#008b45] flex items-center justify-center shrink-0 transition-colors"
                title="Attach image or PDF (max 10MB)"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>
              </button>
              <input
                type="text"
                value={input}
                onChange={e => setInput(e.target.value)}
                disabled={isSending}
                placeholder={`Reply to ${activeConv.customer?.firstName}...`}
                className="flex-1 h-[46px] bg-[#f7f9f7] rounded-full px-[18px] outline-none border border-black/5 focus:border-[#008b45] focus:bg-white transition-all text-[14px]"
              />
              <button
                type="submit"
                disabled={(!input.trim() && !pendingFile) || isSending}
                className="w-[46px] h-[46px] rounded-full bg-[#008b45] flex items-center justify-center text-white hover:bg-[#007339] disabled:opacity-50 transition-colors shrink-0"
              >
                {isSending ? (
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                )}
              </button>
            </form>
          </div>
        </div>
      ) : (
        <div className="hidden lg:flex flex-col flex-1 bg-[#fcfdfc] items-center justify-center p-8 text-center">
          <p className="text-[14px] text-[#68736d] mb-4">Select a conversation or start a new chat.</p>
          <button
            type="button"
            onClick={() => setIsNewChatModalOpen(true)}
            className="px-5 py-2.5 bg-[#008b45] text-white text-[13px] font-bold rounded-full hover:bg-[#007339]"
          >
            + Start New Chat
          </button>
        </div>
      )}

      {/* Assign Agent Modal */}
      {isAssignModalOpen && activeConv && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[24px] p-6 w-full max-w-[400px] shadow-2xl">
            <h3 className="font-manrope text-[18px] font-bold text-ink mb-2">Assign Support Rep / Agent</h3>
            <p className="text-[12px] text-[#68736d] mb-4">
              Route this thread for {activeConv.customer?.firstName} {activeConv.customer?.lastName}.
            </p>
            <div className="space-y-2 max-h-[260px] overflow-y-auto mb-5">
              <button
                type="button"
                onClick={() => handleAssign('')}
                className="w-full text-left p-3 rounded-[12px] bg-[#f7f9f7] hover:bg-[#eef3ef] text-[13px] font-bold text-ink"
              >
                Unassign (Notify All Admins)
              </button>
              {agents.map(agent => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => handleAssign(agent.id)}
                  className="w-full text-left p-3 rounded-[12px] bg-[#f7f9f7] hover:bg-[#eef3ef] text-[13px] font-bold text-ink"
                >
                  {agent.firstName} {agent.lastName}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setIsAssignModalOpen(false)}
              className="w-full py-2.5 bg-white border border-black/10 rounded-full text-[13px] font-bold text-ink"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Start New Chat Modal */}
      {isNewChatModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[24px] p-6 w-full max-w-[460px] max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex justify-between items-center mb-3">
              <div>
                <h3 className="font-manrope text-[18px] font-bold text-ink">Start New Support Chat</h3>
                <p className="text-[12px] text-[#68736d]">Message any customer or sales agent directly.</p>
              </div>
              <button
                type="button"
                onClick={() => setIsNewChatModalOpen(false)}
                className="w-8 h-8 rounded-full bg-[#f7f9f7] flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <input
              type="text"
              value={newChatSearch}
              onChange={e => setNewChatSearch(e.target.value)}
              placeholder="Search customer or agent..."
              className="w-full h-[40px] bg-[#f7f9f7] rounded-[10px] px-3.5 text-[13px] border border-black/10 outline-none focus:border-[#008b45] mb-3"
            />
            <div className="flex-1 overflow-y-auto divide-y divide-black/5">
              {filteredNewChatUsers.map(u => (
                <div key={u.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <strong className="text-[13px] text-ink truncate">{u.firstName} {u.lastName}</strong>
                      {u.role === 'sales' && (
                        <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-bold uppercase">
                          Agent
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-[#68736d] block truncate">{u.email}</span>
                  </div>
                  <button
                    type="button"
                    disabled={isStartingChat}
                    onClick={() => handleStartChatWithUser(u.id)}
                    className="px-3.5 py-1.5 bg-[#008b45] hover:bg-[#007339] text-white text-[11px] font-bold rounded-full shrink-0"
                  >
                    Open Chat
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
