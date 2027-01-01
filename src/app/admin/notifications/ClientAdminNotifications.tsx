"use client";
import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { broadcastNotificationAction } from '@/app/actions/admin-notifications';
import {
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotificationAction,
  clearReadNotificationsAction
} from '@/app/actions/notifications';
import { toast } from '@/components/ui/Toast';

type AdminNotifTab = 'inbox' | 'broadcast';
type InboxFilter = 'all' | 'unread' | 'transactions' | 'messages' | 'updates';

export default function ClientAdminNotifications({
  adminId,
  users,
  initialNotifications = []
}: {
  adminId: string;
  users: any[];
  initialNotifications?: any[];
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<AdminNotifTab>('inbox');
  const [notifications, setNotifications] = useState<any[]>(initialNotifications);
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isInboxBusy, setIsInboxBusy] = useState(false);

  // Broadcast state
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState('all');

  const emitSyncEvent = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('getlands:notifications-updated'));
    }
  };

  // Visibility-aware live polling for incoming admin alerts
  useEffect(() => {
    let isMounted = true;
    const syncAlerts = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const { getLatestNotifications } = await import('@/app/actions/polling');
        const latest = await getLatestNotifications(adminId, 'admin');
        if (latest && Array.isArray(latest) && isMounted) {
          setNotifications(latest);
        }
      } catch (err) {
        console.error('Admin notifications sync error:', err);
      }
    };

    const interval = setInterval(syncAlerts, 10000);
    const onVisibility = () => {
      if (!document.hidden) syncAlerts();
    };
    const onExternalSync = () => syncAlerts();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('getlands:notifications-updated', onExternalSync);

    return () => {
      isMounted = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('getlands:notifications-updated', onExternalSync);
    };
  }, [adminId]);

  const unreadCount = notifications.filter(n => n.unread).length;
  const customersCount = users.filter(u => u.role === 'customer').length;
  const agentsCount = users.filter(u => u.role === 'sales').length;
  const unverifiedKycCount = users.filter(u => u.kycStatus !== 'verified').length;
  const activeInvestorsCount = users.filter(u => (u.holdings?.length || 0) > 0).length;

  const filteredNotifications = notifications.filter(n => {
    if (inboxFilter === 'unread' && !n.unread) return false;
    if (inboxFilter === 'transactions' && n.type !== 'TRANSACTION') return false;
    if (inboxFilter === 'messages' && n.type !== 'MESSAGE') return false;
    if (inboxFilter === 'updates' && (n.type === 'TRANSACTION' || n.type === 'MESSAGE')) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        (n.title || '').toLowerCase().includes(q) ||
        (n.message || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleMarkAsRead = async (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setNotifications(prev => prev.map(n => (n.id === id ? { ...n, unread: false } : n)));
    await markNotificationAsRead(id);
    emitSyncEvent();
  };

  const handleMarkAllRead = async () => {
    setIsInboxBusy(true);
    setNotifications(prev => prev.map(n => ({ ...n, unread: false })));
    await markAllNotificationsAsRead();
    emitSyncEvent();
    toast('All admin notifications marked as read', 'success');
    setIsInboxBusy(false);
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setNotifications(prev => prev.filter(n => n.id !== id));
    await deleteNotificationAction(id);
    emitSyncEvent();
    toast('Notification deleted', 'info');
  };

  const handleClearRead = async () => {
    if (!confirm('Remove all read admin notifications?')) return;
    setIsInboxBusy(true);
    setNotifications(prev => prev.filter(n => n.unread));
    await clearReadNotificationsAction('admin');
    emitSyncEvent();
    toast('Read notifications cleared', 'success');
    setIsInboxBusy(false);
  };

  const handleCardClick = async (notif: any) => {
    if (notif.unread) {
      await handleMarkAsRead(notif.id);
    }
    if (notif.linkUrl) {
      router.push(notif.linkUrl);
    }
  };

  const handleBroadcast = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    setLoading(true);

    const formData = new FormData(formEl);
    const res = await broadcastNotificationAction(formData);

    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      const emailPart = res?.emailsSent ? ` + ${res.emailsSent} email(s)` : '';
      toast(`Broadcast delivered to ${res?.recipientCount || 0} recipient(s)${emailPart}!`, 'success');
      formEl.reset();
      setTarget('all');
    }
  };

  const getIcon = (type: string) => {
    if (type === 'TRANSACTION') {
      return (
        <div className="w-10 h-10 rounded-full bg-[#008b45]/10 text-[#008b45] flex items-center justify-center shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
        </div>
      );
    }
    if (type === 'MESSAGE') {
      return (
        <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
        </div>
      );
    }
    if (type === 'UPDATE' || type === 'MARKETING') {
      return (
        <div className="w-10 h-10 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
        </div>
      );
    }
    return (
      <div className="w-10 h-10 rounded-full bg-gray-100 text-gray-600 flex items-center justify-center shrink-0">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-[1000px]">
      {/* Header & Top Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-manrope text-[26px] font-bold text-ink tracking-tight">
              Admin Notification Center
            </h1>
            {unreadCount > 0 && (
              <span className="px-2.5 py-0.5 bg-[#e53935] text-white text-[11px] font-bold rounded-full">
                {unreadCount} unread
              </span>
            )}
          </div>
          <p className="text-[14px] text-[#68736d] mt-1">
            Monitor live operational alerts and dispatch targeted in-app or email broadcasts.
          </p>
        </div>

        <div className="flex bg-[#eef3ef] p-1 rounded-full w-fit">
          <button
            type="button"
            onClick={() => setActiveTab('inbox')}
            className={`px-4 py-2 rounded-full text-[12px] font-bold transition-colors ${
              activeTab === 'inbox' ? 'bg-[#182a20] text-white shadow-xs' : 'text-[#4a554f] hover:text-ink'
            }`}
          >
            Operational Alerts ({unreadCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('broadcast')}
            className={`px-4 py-2 rounded-full text-[12px] font-bold transition-colors ${
              activeTab === 'broadcast' ? 'bg-[#182a20] text-white shadow-xs' : 'text-[#4a554f] hover:text-ink'
            }`}
          >
            Broadcast Studio
          </button>
        </div>
      </div>

      {/* TAB 1: INCOMING ADMIN OPERATIONAL ALERTS */}
      {activeTab === 'inbox' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-white p-2.5 rounded-[20px] border border-black/5 shadow-xs">
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide">
              {([
                { id: 'all', label: `All (${notifications.length})` },
                { id: 'unread', label: `Unread (${unreadCount})` },
                { id: 'transactions', label: 'Finance & Deposits' },
                { id: 'messages', label: 'Support Messages' },
                { id: 'updates', label: 'KYC & Leads' }
              ] as const).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInboxFilter(tab.id)}
                  className={`px-3.5 py-1.5 rounded-full text-[12px] font-bold whitespace-nowrap transition-colors ${
                    inboxFilter === tab.id
                      ? 'bg-[#008b45] text-white'
                      : 'text-[#68736d] hover:text-ink hover:bg-gray-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search alerts..."
                className="h-[36px] px-3.5 text-[12px] bg-[#f7f9f7] rounded-full border border-black/5 outline-none focus:border-[#008b45] flex-1 md:w-[200px]"
              />
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={isInboxBusy}
                  className="px-3 py-1.5 bg-white border border-black/10 rounded-full text-[11px] font-bold text-ink hover:bg-gray-50 whitespace-nowrap"
                >
                  Mark all read
                </button>
              )}
              {notifications.some(n => !n.unread) && (
                <button
                  type="button"
                  onClick={handleClearRead}
                  disabled={isInboxBusy}
                  className="px-3 py-1.5 bg-white border border-black/10 rounded-full text-[11px] font-bold text-[#68736d] hover:text-red-600 whitespace-nowrap"
                >
                  Clear read
                </button>
              )}
            </div>
          </div>

          <div className="bg-white rounded-[24px] border border-black/5 shadow-xs overflow-hidden divide-y divide-black/5">
            {filteredNotifications.length === 0 ? (
              <div className="py-16 text-center px-4 text-[#68736d] text-[13px]">
                No operational alerts match this filter.
              </div>
            ) : (
              filteredNotifications.map(notif => (
                <div
                  key={notif.id}
                  onClick={() => handleCardClick(notif)}
                  className={`p-[18px_22px] flex items-start gap-4 cursor-pointer transition-colors ${
                    notif.unread ? 'bg-white hover:bg-[#f7faf8]' : 'bg-[#fafbfa]/70 hover:bg-[#f2f5f3]'
                  }`}
                >
                  {getIcon(notif.type)}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <h4 className={`text-[14px] leading-snug ${notif.unread ? 'font-bold text-ink' : 'font-semibold text-[#4d5752]'}`}>
                        {notif.title}
                      </h4>
                      <span className="text-[11px] text-[#8a948e] whitespace-nowrap">
                        {new Date(notif.createdAt).toLocaleString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                    </div>
                    <p className="text-[13px] text-[#68736d] leading-relaxed mb-2">
                      {notif.message}
                    </p>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <span className="px-2 py-0.5 rounded-full bg-black/5 text-[10px] font-bold uppercase tracking-wider text-[#4a554f]">
                          {notif.type}
                        </span>
                        {notif.linkUrl && (
                          <span className="text-[12px] font-bold text-[#008b45]">
                            {notif.actionText || 'Open'} &rarr;
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {notif.unread && (
                          <button
                            type="button"
                            onClick={e => handleMarkAsRead(notif.id, e)}
                            className="text-[11px] font-bold text-[#008b45] hover:underline"
                          >
                            Mark read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={e => handleDelete(notif.id, e)}
                          className="text-[11px] font-bold text-[#8a948e] hover:text-red-600"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 2: BROADCAST & TARGETED STUDIO */}
      {activeTab === 'broadcast' && (
        <div className="bg-white rounded-[24px] p-[28px] border border-black/5 shadow-xs max-w-[820px]">
          <form onSubmit={handleBroadcast} className="space-y-[20px]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-[18px]">
              <div>
                <label className="block text-[13px] font-bold text-ink mb-[8px]">Notification Title</label>
                <input
                  type="text"
                  name="title"
                  required
                  placeholder="e.g. New Commodity Cycle Open!"
                  className="w-full h-[48px] px-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors"
                />
              </div>
              <div>
                <label className="block text-[13px] font-bold text-ink mb-[8px]">Category</label>
                <select
                  name="type"
                  className="w-full h-[48px] px-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors bg-white"
                >
                  <option value="UPDATE">General Update</option>
                  <option value="MARKETING">New Opportunity / Promo</option>
                  <option value="SYSTEM">System / Policy Alert</option>
                  <option value="TRANSACTION">Financial Notice</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[13px] font-bold text-ink mb-[8px]">Target Audience</label>
              <select
                name="target"
                value={target}
                onChange={e => setTarget(e.target.value)}
                className="w-full h-[48px] px-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors bg-white"
              >
                <optgroup label="Audience Segments">
                  <option value="all">All Customers &amp; Sales Agents ({users.length})</option>
                  <option value="customers">Customers Only ({customersCount})</option>
                  <option value="sales">Sales Agents Only ({agentsCount})</option>
                  <option value="active_investors">Active Investors ({activeInvestorsCount})</option>
                  <option value="unverified_kyc">Unverified KYC Users ({unverifiedKycCount})</option>
                </optgroup>
                <optgroup label="Specific User">
                  {users.map(u => (
                    <option key={u.id} value={u.id}>
                      {u.firstName} {u.lastName} ({u.role === 'sales' ? 'Agent' : 'Customer'} • {u.email})
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            <div>
              <label className="block text-[13px] font-bold text-ink mb-[8px]">Message</label>
              <textarea
                name="message"
                required
                rows={4}
                placeholder="Write your clear announcement or alert message here..."
                className="w-full p-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors resize-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-[18px]">
              <div>
                <label className="block text-[13px] font-bold text-ink mb-[8px]">Action Link (Optional)</label>
                <input
                  type="text"
                  name="linkUrl"
                  placeholder="/dashboard/marketplace"
                  className="w-full h-[48px] px-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors"
                />
              </div>
              <div>
                <label className="block text-[13px] font-bold text-ink mb-[8px]">Action Button Label (Optional)</label>
                <input
                  type="text"
                  name="actionText"
                  placeholder="e.g. View Marketplace"
                  className="w-full h-[48px] px-[15px] rounded-[12px] border border-black/10 focus:border-[#008b45] focus:outline-none transition-colors"
                />
              </div>
            </div>

            <label className="flex items-start gap-3 p-4 bg-[#f0fdf4] border border-[#bbf7d0] rounded-[14px] cursor-pointer">
              <input type="checkbox" name="sendEmail" className="mt-1 accent-[#008b45]" />
              <span className="text-[13px] text-[#166534]">
                <strong>Also dispatch branded email copy</strong> to all matched recipients via Resend (in addition to in-app dashboard notification).
              </span>
            </label>

            <div className="pt-[6px]">
              <button
                type="submit"
                disabled={loading}
                className="w-full h-[50px] bg-[#182a20] hover:bg-[#008b45] text-white font-bold rounded-full transition-colors disabled:opacity-50"
              >
                {loading ? 'Delivering Broadcast...' : 'Send Notification Broadcast'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
