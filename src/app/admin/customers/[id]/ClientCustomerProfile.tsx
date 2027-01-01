"use client";
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatCurrency } from '@/lib/mockData';
import { toCustomerSlug, getCustomerProfileUrl } from '@/lib/customerSlug';
import { toast } from '@/components/ui/Toast';
import {
  updateCustomerProfileAction,
  upsertCustomerBankAccountAction,
  assignOpportunityAction,
  editCustomerHoldingAction,
  adjustCustomerWalletAction,
  generateClaimLinkAction,
  impersonateUserAction,
  deleteCustomerAction,
  createCustomPayoutAction,
  deleteScheduledPayoutAction,
  rolloverAndTopUpAction
} from '@/app/actions/admin-customers';
import { deleteHoldingAction, approveDraftHoldingAction } from '@/app/actions/admin-ops';
import { approveTransaction, rejectTransaction } from '@/app/actions/admin';
import AgentRoleToggle from './AgentRoleToggle';
import { RecordReferralModal } from '../LegacyReferralModal';
import ClientPayoutRow from '../../finance/ClientPayoutRow';
import ClientCommissionRow from '../../finance/ClientCommissionRow';

type ProfileTab = 'overview' | 'holdings' | 'payouts' | 'referrals' | 'transactions' | 'details';

export default function ClientCustomerProfile({
  user,
  ledger,
  referrer,
  referredUsers = [],
  opportunities = [],
  returnPlans = [],
  allUsers = []
}: {
  user: any;
  ledger: any;
  referrer?: any;
  referredUsers?: any[];
  opportunities?: any[];
  returnPlans?: any[];
  allUsers?: any[];
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [loading, setLoading] = useState(false);

  // Modals state
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [isAssignHoldingOpen, setIsAssignHoldingOpen] = useState(false);
  const [editingHolding, setEditingHolding] = useState<any | null>(null);
  const [isWalletModalOpen, setIsWalletModalOpen] = useState(false);
  const [isAddPayoutOpen, setIsAddPayoutOpen] = useState(false);
  const [isRolloverOpen, setIsRolloverOpen] = useState(false);

  // Assign holding form state
  const [selectedOppId, setSelectedOppId] = useState(opportunities[0]?.id || '');
  const [walletMode, setWalletMode] = useState<'credit' | 'deduct'>('credit');

  // Rollover / Compound & Top-Up modal state
  const farmOpps = opportunities.filter((o: any) => o.category === 'farm');
  const defaultRolloverOpp = farmOpps[0]?.id || opportunities[0]?.id || '';
  const defaultQuarterlyPlan =
    returnPlans.find((p: any) => p.intervalMonths === 3)?.id || returnPlans[0]?.id || '';
  const [rolloverHoldingIds, setRolloverHoldingIds] = useState<string[]>([]);
  const [rolloverWalletAmount, setRolloverWalletAmount] = useState<string>('0');
  const [rolloverFreshAmount, setRolloverFreshAmount] = useState<string>('0');
  const [rolloverBankRef, setRolloverBankRef] = useState<string>('');
  const [rolloverOppId, setRolloverOppId] = useState<string>(defaultRolloverOpp);
  const [rolloverPlanId, setRolloverPlanId] = useState<string>(defaultQuarterlyPlan);
  const [rolloverUnits, setRolloverUnits] = useState<string>('1');
  const [rolloverUnitsTouched, setRolloverUnitsTouched] = useState<boolean>(false);
  const [rolloverStartDate, setRolloverStartDate] = useState<string>(
    new Date().toISOString().split('T')[0]
  );
  const [rolloverTriggerComm, setRolloverTriggerComm] = useState<boolean>(true);
  const [rolloverNotify, setRolloverNotify] = useState<boolean>(true);

  const activeHoldingsList = (user.holdings || []).filter((h: any) => h.status === 'active');
  const rolloverRolledPrincipal = activeHoldingsList
    .filter((h: any) => rolloverHoldingIds.includes(h.id))
    .reduce((sum: number, h: any) => sum + (h.totalAmount || 0), 0);
  const rolloverWalletNum = Math.max(0, parseFloat(rolloverWalletAmount || '0') || 0);
  const rolloverFreshNum = Math.max(0, parseFloat(rolloverFreshAmount || '0') || 0);
  const rolloverTotalCapital =
    Math.round((rolloverRolledPrincipal + rolloverWalletNum + rolloverFreshNum) * 100) / 100;
  const rolloverTargetOpp = opportunities.find((o: any) => o.id === rolloverOppId);
  const rolloverTargetPlan = returnPlans.find((p: any) => p.id === rolloverPlanId);
  const rolloverOppUnitPrice =
    rolloverTargetOpp?.slotPrice ||
    rolloverTargetOpp?.price ||
    rolloverTargetOpp?.acquisitionPrice ||
    0;

  useEffect(() => {
    if (!rolloverUnitsTouched && rolloverOppUnitPrice > 0 && rolloverTotalCapital > 0) {
      const calc = Math.round((rolloverTotalCapital / rolloverOppUnitPrice) * 100) / 100;
      setRolloverUnits(String(calc));
    }
  }, [rolloverTotalCapital, rolloverOppUnitPrice, rolloverUnitsTouched]);

  const cleanSlug = toCustomerSlug(user);

  // Replace ugly UUID in browser address bar with clean human-readable slug
  useEffect(() => {
    if (typeof window !== 'undefined' && cleanSlug) {
      const targetPath = `/admin/customers/${cleanSlug}`;
      if (window.location.pathname !== targetPath) {
        window.history.replaceState(null, '', targetPath);
      }
    }
  }, [cleanSlug]);

  const activeBank = user.bankAccounts?.find((b: any) => b.status === 'active');
  const displayBankName = activeBank?.bankName || user.bankName || '';
  const displayAccountNumber = activeBank?.accountNumber || user.accountNumber || '';
  const displayAccountName =
    activeBank?.accountName || user.accountName || `${user.firstName} ${user.lastName}`.trim();

  const totalPortfolioValue = (user.holdings || [])
    .filter((h: any) => h.status === 'active')
    .reduce((sum: number, h: any) => sum + (h.totalAmount || 0), 0);
  const activeHoldingsCount = (user.holdings || []).filter((h: any) => h.status === 'active').length;

  const pendingPayoutsCount = (ledger?.payouts || []).filter((p: any) => p.status === 'PENDING').length;
  const pendingCommissionsCount = (ledger?.commissions || []).filter(
    (c: any) => c.status === 'PENDING'
  ).length;

  const handleCopyText = (text: string, label: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast(`${label} copied to clipboard`, 'success');
  };

  const handleCopyClaimLink = async (sendEmail: boolean) => {
    setLoading(true);
    const res = await generateClaimLinkAction(user.id, sendEmail);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else if (res?.claimUrl) {
      navigator.clipboard.writeText(res.claimUrl);
      toast(
        sendEmail
          ? 'Claim email sent and link copied to clipboard!'
          : 'Account setup link copied! You can paste it into WhatsApp.',
        'success'
      );
    }
  };

  const handleImpersonate = async () => {
    if (
      !confirm(
        `Log in as ${user.firstName} ${user.lastName}? You can return to Admin at any time from the top banner.`
      )
    )
      return;
    setLoading(true);
    try {
      const res = await impersonateUserAction(user.id);
      if (res.success) {
        window.location.href = res.targetRole === 'sales' ? '/agent' : '/dashboard';
      }
    } catch (e: any) {
      toast(e.message || 'Failed to impersonate user', 'error');
      setLoading(false);
    }
  };

  const handleDeleteCustomer = async () => {
    if (
      !confirm(
        `Are you sure you want to permanently delete ${user.firstName} ${user.lastName} and all their holdings and transactions? This cannot be undone.`
      )
    )
      return;
    setLoading(true);
    const res = await deleteCustomerAction(user.id);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Customer deleted', 'info');
      router.push('/admin/customers');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('userId', user.id);
    const res = await updateCustomerProfileAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Customer profile updated!', 'success');
      setIsEditProfileOpen(false);
      router.refresh();
    }
  };

  const handleSaveBank = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('userId', user.id);
    const res = await upsertCustomerBankAccountAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Bank account saved for customer!', 'success');
      setIsBankModalOpen(false);
      router.refresh();
    }
  };

  const handleAssignHolding = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('userId', user.id);
    const res = await assignOpportunityAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Investment assigned, payout schedule generated, and customer notified!', 'success');
      setIsAssignHoldingOpen(false);
      router.refresh();
    }
  };

  const handleEditHolding = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingHolding) return;
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('holdingId', editingHolding.id);
    const res = await editCustomerHoldingAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Holding updated successfully!', 'success');
      setEditingHolding(null);
      router.refresh();
    }
  };

  const handleDeleteHolding = async (holdingId: string, title: string) => {
    if (
      !confirm(
        `Delete holding "${title}"? This will also delete its scheduled payouts and linked commissions.`
      )
    )
      return;
    setLoading(true);
    try {
      await deleteHoldingAction(holdingId);
      toast('Holding deleted', 'info');
      router.refresh();
    } catch (e: any) {
      toast(e.message || 'Failed to delete holding', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleApproveDraftHolding = async (holdingId: string) => {
    if (!confirm('Approve and activate this pending holding?')) return;
    setLoading(true);
    try {
      const fd = new FormData();
      fd.set('holdingId', holdingId);
      await approveDraftHoldingAction(fd);
      toast('Holding activated and payout schedule created!', 'success');
      router.refresh();
    } catch (e: any) {
      toast(e.message || 'Failed to approve holding', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAdjustWallet = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('userId', user.id);
    fd.set('mode', walletMode);
    const res = await adjustCustomerWalletAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Wallet balance updated!', 'success');
      setIsWalletModalOpen(false);
      router.refresh();
    }
  };

  const openRolloverModal = () => {
    setRolloverHoldingIds([]);
    setRolloverWalletAmount(user.walletBalance > 0 ? String(user.walletBalance) : '0');
    setRolloverFreshAmount('0');
    setRolloverBankRef('');
    setRolloverOppId(defaultRolloverOpp);
    setRolloverPlanId(defaultQuarterlyPlan);
    setRolloverUnitsTouched(false);
    setRolloverStartDate(new Date().toISOString().split('T')[0]);
    setRolloverTriggerComm(true);
    setRolloverNotify(true);
    setIsRolloverOpen(true);
  };

  const toggleRolloverHolding = (holdingId: string) => {
    setRolloverUnitsTouched(false);
    setRolloverHoldingIds(prev =>
      prev.includes(holdingId) ? prev.filter(id => id !== holdingId) : [...prev, holdingId]
    );
  };

  const handleRolloverSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (rolloverTotalCapital <= 0) {
      toast('Select at least one holding, wallet amount, or fresh deposit.', 'error');
      return;
    }
    if (rolloverWalletNum > (user.walletBalance || 0) + 0.01) {
      toast('Wallet amount exceeds customer available wallet balance.', 'error');
      return;
    }

    const breakdownParts: string[] = [];
    if (rolloverRolledPrincipal > 0) {
      breakdownParts.push(`Rolled Principal: ${formatCurrency(rolloverRolledPrincipal)} (${rolloverHoldingIds.length} holding${rolloverHoldingIds.length === 1 ? '' : 's'} will be marked Completed & pending payouts Cancelled)`);
    }
    if (rolloverWalletNum > 0) {
      breakdownParts.push(`Wallet Compounded: ${formatCurrency(rolloverWalletNum)} (deducted cleanly from wallet)`);
    }
    if (rolloverFreshNum > 0) {
      breakdownParts.push(`Fresh Bank Top-Up: ${formatCurrency(rolloverFreshNum)} (logged as fresh cash inflow)`);
    }

    if (
      !confirm(
        `Confirm Rollover & Consolidation for ${user.firstName} ${user.lastName}?\n\n${breakdownParts.join('\n')}\n\nNew Active Holding: ${formatCurrency(rolloverTotalCapital)} in ${rolloverTargetOpp?.title || 'Selected Asset'}${rolloverTargetPlan ? ` (${rolloverTargetPlan.name} ${rolloverTargetPlan.ratePercent}%)` : ''}`
      )
    ) {
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.set('userId', user.id);
      fd.set('sourceHoldingIds', JSON.stringify(rolloverHoldingIds));
      fd.set('walletAmount', String(rolloverWalletNum));
      fd.set('freshDepositAmount', String(rolloverFreshNum));
      fd.set('bankReference', rolloverBankRef);
      fd.set('opportunityId', rolloverOppId);
      if (rolloverPlanId) fd.set('planId', rolloverPlanId);
      fd.set('units', rolloverUnits || '1');
      fd.set('dateAcquired', rolloverStartDate);
      if (rolloverTriggerComm) fd.set('triggerCommissionOnFresh', 'true');
      if (rolloverNotify) fd.set('notifyCustomer', 'true');

      const res = await rolloverAndTopUpAction(fd);
      if (res?.error) {
        toast(res.error, 'error');
      } else {
        toast(
          `Rollover complete! New ${formatCurrency(rolloverTotalCapital)} cycle activated and payout schedule generated.`,
          'success'
        );
        setIsRolloverOpen(false);
        router.refresh();
      }
    } catch (err: any) {
      toast(err.message || 'Failed to complete rollover', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAddCustomPayout = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    const fd = new FormData(e.currentTarget);
    fd.set('userId', user.id);
    const res = await createCustomPayoutAction(fd);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Custom payout scheduled!', 'success');
      setIsAddPayoutOpen(false);
      router.refresh();
    }
  };

  const handleDeletePayout = async (payoutId: string) => {
    if (!confirm('Remove this scheduled payout installment?')) return;
    setLoading(true);
    const res = await deleteScheduledPayoutAction(payoutId);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Scheduled payout removed', 'info');
      router.refresh();
    }
  };

  const handleApproveTx = async (txId: string) => {
    setLoading(true);
    const res = await approveTransaction(txId);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Transaction approved!', 'success');
      router.refresh();
    }
  };

  const handleRejectTx = async (txId: string) => {
    if (!confirm('Reject this pending transaction?')) return;
    setLoading(true);
    const res = await rejectTransaction(txId);
    setLoading(false);
    if (res?.error) {
      toast(res.error, 'error');
    } else {
      toast('Transaction rejected', 'info');
      router.refresh();
    }
  };

  return (
    <div className="space-y-[30px] max-w-[1150px] mx-auto pb-[80px]">
      {/* Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-[16px]">
        <div className="flex items-center gap-[15px]">
          <Link
            href="/admin/customers"
            className="w-[40px] h-[40px] bg-white border border-black/10 rounded-full flex items-center justify-center text-ink hover:bg-[#f7f9f7] transition-colors shrink-0"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="19" y1="12" x2="5" y2="12"></line>
              <polyline points="12 19 5 12 12 5"></polyline>
            </svg>
          </Link>
          <div>
            <div className="flex items-center gap-[10px] flex-wrap">
              <h1 className="font-manrope text-[24px] lg:text-[30px] tracking-[-0.03em] font-bold text-ink leading-none">
                {user.firstName} {user.lastName}
              </h1>
              {user.role === 'sales' ? (
                <span className="px-[10px] py-[4px] bg-[#f5a623]/15 text-[#b26a00] text-[10px] font-bold uppercase tracking-wider rounded-full">
                  Sales Agent {user.referralCode ? `• ${user.referralCode}` : ''}
                </span>
              ) : (
                <span className="px-[10px] py-[4px] bg-black/5 text-[#68736d] text-[10px] font-bold uppercase tracking-wider rounded-full">
                  Customer
                </span>
              )}
              <span
                className={`px-[10px] py-[4px] text-[10px] font-bold uppercase tracking-wider rounded-full ${
                  user.kycStatus === 'verified'
                    ? 'bg-[#eef3ef] text-[#008b45]'
                    : user.kycStatus === 'pending'
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-gray-100 text-gray-600'
                }`}
              >
                KYC: {user.kycStatus || 'unverified'}
              </span>
            </div>
            <p className="text-[13px] text-[#68736d] mt-[6px]">
              {user.email}
              {user.phoneNumber ? ` • ${user.phoneNumber}` : ''}
              {' • Joined '}
              {new Date(user.createdAt).toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric'
              })}
            </p>
          </div>
        </div>

        {/* Action Toolbar */}
        <div className="flex items-center flex-wrap gap-[8px]">
          <button
            type="button"
            onClick={() => setIsEditProfileOpen(true)}
            className="px-[14px] py-[9px] bg-white border border-black/10 hover:border-[#008b45] text-ink hover:text-[#008b45] text-[12px] font-bold rounded-full transition-colors"
          >
            Edit Profile &amp; KYC
          </button>
          <button
            type="button"
            onClick={() => setIsAssignHoldingOpen(true)}
            className="px-[16px] py-[9px] bg-[#008b45] hover:bg-[#007339] text-white text-[12px] font-bold rounded-full transition-colors shadow-sm"
          >
            + Assign Investment
          </button>
          <button
            type="button"
            onClick={() => handleCopyClaimLink(false)}
            disabled={loading}
            className="px-[14px] py-[9px] bg-white border border-black/10 hover:bg-[#f7f9f7] text-ink text-[12px] font-bold rounded-full transition-colors"
            title="Copy password setup link to share on WhatsApp"
          >
            Copy Claim Link
          </button>
          <button
            type="button"
            onClick={handleImpersonate}
            disabled={loading}
            className="px-[14px] py-[9px] bg-[#182a20] hover:bg-black text-white text-[12px] font-bold rounded-full transition-colors"
          >
            Login As {user.firstName}
          </button>
          <AgentRoleToggle
            userId={user.id}
            initialRole={user.role}
            userName={`${user.firstName} ${user.lastName}`}
            referralCode={user.referralCode}
          />
          {user.role === 'sales' && user.agentContractSignedAt && (
            <a
              href={`/api/documents/agent-contract?userId=${user.id}`}
              target="_blank"
              rel="noreferrer"
              className="px-[14px] py-[9px] bg-white border border-black/10 hover:border-[#008b45] text-ink hover:text-[#008b45] text-[12px] font-bold rounded-full transition-colors inline-flex items-center gap-1.5"
              title="View Signed Sales Agent Contract"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
              Signed Agent Contract
            </a>
          )}
          <RecordReferralModal referrerUserId={user.id} />
        </div>
      </div>

      {/* Key Financial Metric Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-[14px]">
        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm">
          <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
            Active Portfolio
          </span>
          <strong className="font-manrope text-[20px] font-bold text-[#008b45] block leading-tight">
            {formatCurrency(totalPortfolioValue)}
          </strong>
          <span className="text-[11px] text-[#68736d] mt-[4px] block">
            {activeHoldingsCount} active holding{activeHoldingsCount === 1 ? '' : 's'}
          </span>
        </div>

        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm flex flex-col justify-between">
          <div>
            <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
              Wallet Balance
            </span>
            <strong className="font-manrope text-[20px] font-bold text-ink block leading-tight">
              {formatCurrency(user.walletBalance || 0)}
            </strong>
          </div>
          <button
            type="button"
            onClick={() => setIsWalletModalOpen(true)}
            className="text-[11px] font-bold text-[#008b45] hover:underline text-left mt-[6px]"
          >
            + Adjust Balance &rarr;
          </button>
        </div>

        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm">
          <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
            Total Invested
          </span>
          <strong className="font-manrope text-[20px] font-bold text-ink block leading-tight">
            {formatCurrency(ledger?.totalDeposited || totalPortfolioValue)}
          </strong>
          <span className="text-[11px] text-[#68736d] mt-[4px] block">
            All-time capital inflow
          </span>
        </div>

        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm">
          <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
            Scheduled ROI
          </span>
          <strong className="font-manrope text-[20px] font-bold text-[#008b45] block leading-tight">
            {formatCurrency(ledger?.totalExpectedROI || 0)}
          </strong>
          <span className="text-[11px] text-[#68736d] mt-[4px] block">
            {pendingPayoutsCount} pending payout{pendingPayoutsCount === 1 ? '' : 's'}
          </span>
        </div>

        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm">
          <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
            Bank Account
          </span>
          {displayBankName && displayAccountNumber ? (
            <>
              <strong className="font-mono text-[15px] font-bold text-ink block leading-tight">
                {displayAccountNumber}
              </strong>
              <span className="text-[11px] text-[#68736d] truncate block mt-[2px]">
                {displayBankName}
              </span>
            </>
          ) : (
            <span className="text-[12px] text-amber-600 font-bold block">No bank saved</span>
          )}
          <button
            type="button"
            onClick={() => setIsBankModalOpen(true)}
            className="text-[11px] font-bold text-[#008b45] hover:underline text-left mt-[4px]"
          >
            {displayAccountNumber ? 'Edit Bank →' : '+ Add Bank →'}
          </button>
        </div>

        <div className="bg-white p-[18px] rounded-[20px] border border-black/5 shadow-sm">
          <span className="block text-[10px] text-[#7a847f] font-bold uppercase tracking-wider mb-[4px]">
            Referral Network
          </span>
          <strong className="font-manrope text-[20px] font-bold text-ink block leading-tight">
            {referredUsers.length} Client{referredUsers.length === 1 ? '' : 's'}
          </strong>
          <span className="text-[11px] text-[#68736d] mt-[4px] block">
            {pendingCommissionsCount > 0
              ? `${pendingCommissionsCount} commission due`
              : referrer
                ? `Ref by ${referrer.firstName}`
                : 'Direct signup'}
          </span>
        </div>
      </div>

      {/* Section Navigation Tabs */}
      <div className="flex gap-[24px] border-b border-black/10 overflow-x-auto scrollbar-hide">
        {([
          { id: 'overview', label: 'Full Overview' },
          { id: 'holdings', label: `Holdings & Docs (${user.holdings?.length || 0})` },
          { id: 'payouts', label: `Scheduled Payouts (${ledger?.payouts?.length || 0})` },
          {
            id: 'referrals',
            label: `Referrals & Commissions (${(ledger?.commissions?.length || 0) + referredUsers.length})`
          },
          { id: 'transactions', label: `Transactions (${user.transactions?.length || 0})` },
          { id: 'details', label: 'Personal, KYC & Bank' }
        ] as const).map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`whitespace-nowrap pb-[14px] text-[13px] font-bold relative transition-colors ${
              activeTab === t.id ? 'text-ink' : 'text-[#68736d] hover:text-ink'
            }`}
          >
            {t.label}
            {activeTab === t.id && (
              <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#008b45]"></div>
            )}
          </button>
        ))}
      </div>

      {/* HOLDINGS & DOCUMENTS SECTION */}
      {(activeTab === 'overview' || activeTab === 'holdings') && (
        <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden">
          <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex flex-col sm:flex-row sm:items-center justify-between gap-[10px]">
            <div>
              <h3 className="font-manrope text-[16px] font-bold text-ink">
                Investment Holdings &amp; Legal Documents
              </h3>
              <p className="text-[12px] text-[#68736d]">
                View, edit, or assign holdings and download official receipts, agreements, and certificates.
              </p>
            </div>
            <div className="flex items-center gap-[8px] flex-wrap">
              <button
                type="button"
                onClick={openRolloverModal}
                className="px-[16px] py-[8px] bg-[#182a20] hover:bg-[#008b45] text-white text-[12px] font-bold rounded-full transition-colors w-fit"
              >
                ↻ Rollover / Compound &amp; Top-Up
              </button>
              <button
                type="button"
                onClick={() => setIsAssignHoldingOpen(true)}
                className="px-[16px] py-[8px] bg-[#008b45] hover:bg-[#007339] text-white text-[12px] font-bold rounded-full transition-colors w-fit"
              >
                + Assign New Investment
              </button>
            </div>
          </div>

          <div className="divide-y divide-black/5">
            {(!user.holdings || user.holdings.length === 0) ? (
              <div className="p-[40px] text-center text-[13px] text-[#68736d]">
                No holdings found for this customer yet. Click &ldquo;+ Assign New Investment&rdquo; above to add one.
              </div>
            ) : (
              user.holdings.map((h: any) => (
                <div
                  key={h.id}
                  className="p-[20px_24px] flex flex-col lg:flex-row justify-between lg:items-center gap-[20px] hover:bg-[#fcfdfc] transition-colors"
                >
                  <div className="space-y-[6px]">
                    <div className="flex items-center gap-[8px] flex-wrap">
                      <strong className="text-[16px] text-ink">
                        {h.opportunity?.title || 'Investment Holding'}
                      </strong>
                      <span
                        className={`px-[8px] py-[2px] rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          h.status === 'active'
                            ? 'bg-[#eef3ef] text-[#008b45]'
                            : h.status === 'pending'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {h.status}
                      </span>
                      {h.planName && (
                        <span className="px-[8px] py-[2px] bg-black/5 text-ink text-[10px] font-bold rounded-full">
                          {h.planName}
                        </span>
                      )}
                      {h.ratePercent && (
                        <span className="px-[8px] py-[2px] bg-[#eef3ef] text-[#008b45] text-[10px] font-bold rounded-full">
                          {h.ratePercent}% ROI
                        </span>
                      )}
                    </div>

                    <div className="text-[13px] text-[#68736d]">
                      Acquired: <strong>{new Date(h.dateAcquired).toLocaleDateString()}</strong> •{' '}
                      <strong>{h.units}</strong> Unit{h.units === 1 ? '' : 's'}
                      {h.plotNumber && (
                        <span>
                          {' '}• Plot: <strong className="text-ink">{h.plotNumber}</strong>
                        </span>
                      )}
                      {h.paymentStatus && h.opportunity?.category === 'land' && (
                        <span className={`ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          h.paymentStatus === 'paid_in_full'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                        }`}>
                          {h.paymentStatus === 'paid_in_full' ? 'Paid in full' : 'Installment active'}
                        </span>
                      )}
                      {h.maturityDate && (
                        <span>
                          {' '}
                          • Maturity: <strong>{new Date(h.maturityDate).toLocaleDateString()}</strong>
                        </span>
                      )}
                      {h.referenceCode && (
                        <span className="font-mono text-[12px] ml-[6px] text-[#7a847f]">
                          ({h.referenceCode})
                        </span>
                      )}
                    </div>

                    <div className="text-[18px] font-manrope font-bold text-[#008b45]">
                      {formatCurrency(h.totalAmount)}
                    </div>

                    <div className="flex items-center gap-[12px] pt-[4px] flex-wrap">
                      <button
                        type="button"
                        onClick={() => setEditingHolding(h)}
                        className="text-[12px] font-bold text-[#182a20] hover:text-[#008b45] underline"
                      >
                        Edit Holding / Terms
                      </button>
                      {h.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => handleApproveDraftHolding(h.id)}
                          className="text-[12px] font-bold text-[#008b45] hover:underline"
                        >
                          Approve &amp; Activate
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteHolding(h.id, h.opportunity?.title || 'Holding')
                        }
                        className="text-[12px] font-bold text-[#e53935] hover:underline"
                      >
                        Delete Holding
                      </button>
                    </div>
                  </div>

                  {/* Document Links */}
                  <div className="flex flex-wrap lg:flex-col gap-[10px] lg:items-end">
                    <a
                      href={`/api/documents/receipt/${h.id}?t=${Date.now()}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-[12px] py-[6px] bg-[#f7f9f7] hover:bg-[#eef3ef] rounded-full flex items-center gap-[8px] text-[12px] font-bold text-[#008b45] transition-colors"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                        <polyline points="14 2 14 8 20 8"></polyline>
                      </svg>
                      Official Receipt
                    </a>

                    <a
                      href={`/api/documents/agreement/${h.id}?t=${Date.now()}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-[12px] py-[6px] bg-[#f7f9f7] hover:bg-[#eef3ef] rounded-full flex items-center gap-[8px] text-[12px] font-bold text-[#008b45] transition-colors"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                        <polyline points="14 2 14 8 20 8"></polyline>
                      </svg>
                      {h.opportunity?.category === 'land'
                        ? (h.paymentStatus === 'paid_in_full' ? 'Deed of Assignment' : 'Contract of Sale')
                        : (h.opportunity?.category === 'land_banking' ? 'Land Banking Agreement' : 'Subscription Agreement')}
                    </a>

                    <a
                      href={`/api/documents/certificate/${h.id}?t=${Date.now()}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-[12px] py-[6px] bg-[#f7f9f7] hover:bg-[#eef3ef] rounded-full flex items-center gap-[8px] text-[12px] font-bold text-[#008b45] transition-colors"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="8" r="7"></circle>
                        <polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"></polyline>
                      </svg>
                      {h.opportunity?.category === 'land' ? 'Land Allocation Cert' : 'Investment Certificate'}
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* SCHEDULED PAYOUTS SECTION */}
      {(activeTab === 'overview' || activeTab === 'payouts') && (
        <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden">
          <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex flex-col sm:flex-row sm:items-center justify-between gap-[10px]">
            <div>
              <h3 className="font-manrope text-[16px] font-bold text-ink">
                Scheduled Payouts Breakdown
              </h3>
              <p className="text-[12px] text-[#68736d]">
                Pay any installment directly to {user.firstName}&apos;s bank account or credit their Getlands wallet.
              </p>
            </div>
            {user.holdings?.length > 0 && (
              <button
                type="button"
                onClick={() => setIsAddPayoutOpen(true)}
                className="px-[14px] py-[8px] bg-white border border-black/10 hover:border-[#008b45] text-ink hover:text-[#008b45] text-[12px] font-bold rounded-full transition-colors w-fit"
              >
                + Schedule Custom Payout
              </button>
            )}
          </div>

          <div className="p-[20px]">
            {(!ledger?.payouts || ledger.payouts.length === 0) ? (
              <div className="text-center p-[30px] text-[#68736d] text-[13px] bg-[#f7f9f7] rounded-[16px]">
                No scheduled payouts found for this customer.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[750px]">
                  <thead>
                    <tr className="border-b border-black/5 text-[11px] text-[#7a847f] uppercase tracking-wider">
                      <th className="p-[10px_0] font-bold w-[120px]">Due Date</th>
                      <th className="p-[10px] font-bold">Customer &amp; Bank</th>
                      <th className="p-[10px] font-bold">Investment</th>
                      <th className="p-[10px] font-bold">Amount</th>
                      <th className="p-[10px] font-bold text-right">Action / Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5">
                    {ledger.payouts.map((payout: any) => (
                      <ClientPayoutRow
                        key={payout.id}
                        payout={payout}
                        formatCurrency={formatCurrency}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SALES AGENT COMMISSIONS & REFERRALS SECTION */}
      {(activeTab === 'overview' || activeTab === 'referrals') && (
        <div className="space-y-[24px]">
          {ledger?.commissions && ledger.commissions.length > 0 && (
            <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden">
              <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex justify-between items-center">
                <div>
                  <h3 className="font-manrope text-[16px] font-bold text-ink">
                    Sales Agent Commission Ledger
                  </h3>
                  <p className="text-[12px] text-[#68736d]">
                    Pay pending referral commissions directly to bank or credit to wallet.
                  </p>
                </div>
                <span className="text-[12px] font-bold text-amber-600">
                  {pendingCommissionsCount} Pending
                </span>
              </div>

              <div className="p-[20px] overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[750px]">
                  <thead>
                    <tr className="border-b border-black/5 text-[11px] text-[#7a847f] uppercase tracking-wider">
                      <th className="p-[10px_0] font-bold w-[130px]">Date &amp; Escrow</th>
                      <th className="p-[10px] font-bold">Agent &amp; Bank</th>
                      <th className="p-[10px] font-bold">Client &amp; Deal</th>
                      <th className="p-[10px] font-bold">Commission</th>
                      <th className="p-[10px] font-bold text-right">Action / Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5">
                    {ledger.commissions.map((comm: any) => (
                      <ClientCommissionRow
                        key={comm.id}
                        commission={comm}
                        formatCurrency={formatCurrency}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Referred Clients List */}
          <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden">
            <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex flex-col sm:flex-row sm:items-center justify-between gap-[10px]">
              <div>
                <h3 className="font-manrope text-[16px] font-bold text-ink">
                  Referral Network &amp; Attribution
                </h3>
                <p className="text-[12px] text-[#68736d]">
                  {referrer ? (
                    <>
                      Referred by{' '}
                      <Link
                        href={getCustomerProfileUrl(referrer)}
                        className="font-bold text-[#008b45] hover:underline"
                      >
                        {referrer.firstName} {referrer.lastName} ({referrer.email})
                      </Link>
                    </>
                  ) : (
                    'Not linked to an upstream referrer. You can assign a referrer in Edit Profile.'
                  )}
                </p>
              </div>
              <RecordReferralModal referrerUserId={user.id} />
            </div>

            <div className="p-[20px]">
              {referredUsers.length === 0 ? (
                <div className="text-center p-[24px] text-[13px] text-[#68736d] bg-[#f7f9f7] rounded-[16px]">
                  This user has not referred any clients yet.
                </div>
              ) : (
                <div className="divide-y divide-black/5">
                  {referredUsers.map((ru: any) => {
                    const ruTotal = (ru.holdings || []).reduce(
                      (s: number, h: any) => s + (h.totalAmount || 0),
                      0
                    );
                    return (
                      <div
                        key={ru.id}
                        className="py-[12px] flex items-center justify-between gap-[15px]"
                      >
                        <div>
                          <Link
                            href={getCustomerProfileUrl(ru)}
                            className="font-bold text-[14px] text-ink hover:text-[#008b45] hover:underline block"
                          >
                            {ru.firstName} {ru.lastName}
                          </Link>
                          <span className="text-[12px] text-[#68736d]">
                            {ru.email} • Joined {new Date(ru.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        <div className="text-right">
                          <strong className="text-[14px] text-[#008b45] block">
                            {formatCurrency(ruTotal)}
                          </strong>
                          <span className="text-[11px] text-[#68736d]">
                            {ru.holdings?.length || 0} holding{ru.holdings?.length === 1 ? '' : 's'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PERSONAL, KYC & BANK DETAILS SECTION */}
      {(activeTab === 'overview' || activeTab === 'details') && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-[24px]">
          {/* Bank Details Card */}
          <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden flex flex-col">
            <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex justify-between items-center">
              <h3 className="font-manrope text-[16px] font-bold text-ink">
                Bank Account &amp; Payout Details
              </h3>
              <button
                type="button"
                onClick={() => setIsBankModalOpen(true)}
                className="px-[14px] py-[6px] bg-[#eef3ef] hover:bg-[#008b45] text-[#008b45] hover:text-white text-[12px] font-bold rounded-full transition-colors"
              >
                {displayAccountNumber ? 'Update Bank Account' : '+ Add Bank Account'}
              </button>
            </div>
            <div className="p-[24px] space-y-[15px]">
              {!displayBankName && !displayAccountNumber ? (
                <div className="p-[24px] text-center bg-[#f7f9f7] rounded-[16px] text-[13px] text-[#68736d]">
                  No bank account saved yet. Click &ldquo;+ Add Bank Account&rdquo; above to add the customer&apos;s bank details.
                </div>
              ) : (
                <div className="border-2 border-[#008b45] bg-[#eef3ef]/40 rounded-[16px] p-[18px] flex items-center justify-between relative">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#008b45] block mb-[2px]">
                      Active Payout Account
                    </span>
                    <div className="font-bold text-ink text-[15px]">{displayBankName}</div>
                    <div className="text-[18px] text-ink font-mono font-bold tracking-widest my-[2px]">
                      {displayAccountNumber}
                    </div>
                    <div className="text-[12px] text-[#4a554f] font-medium">
                      {displayAccountName}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyText(displayAccountNumber, 'Account number')}
                    className="px-[14px] py-[8px] bg-white border border-black/10 hover:bg-[#008b45] text-ink hover:text-white text-[12px] font-bold rounded-full transition-colors"
                  >
                    Copy Number
                  </button>
                </div>
              )}

              {user.bankAccounts?.filter((b: any) => b.status === 'retired').length > 0 && (
                <div className="pt-[10px]">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#7a847f] block mb-[8px]">
                    Previous / Retired Accounts
                  </span>
                  <div className="space-y-[8px]">
                    {user.bankAccounts
                      .filter((b: any) => b.status === 'retired')
                      .map((bank: any) => (
                        <div
                          key={bank.id}
                          className="border border-gray-200 bg-gray-50 rounded-[12px] p-[12px] text-[12px] text-gray-600"
                        >
                          <strong>{bank.bankName}</strong> • {bank.accountNumber} ({bank.accountName})
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Personal, KYC & Next of Kin Card */}
          <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden flex flex-col">
            <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex justify-between items-center">
              <h3 className="font-manrope text-[16px] font-bold text-ink">
                Personal, KYC &amp; Next of Kin
              </h3>
              <button
                type="button"
                onClick={() => setIsEditProfileOpen(true)}
                className="px-[14px] py-[6px] bg-[#f4f7f5] hover:bg-ink text-ink hover:text-white text-[12px] font-bold rounded-full transition-colors"
              >
                Edit Details
              </button>
            </div>
            <div className="p-[24px] grid grid-cols-1 sm:grid-cols-2 gap-[16px] text-[13px]">
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Full Name
                </span>
                <strong className="text-ink">
                  {user.firstName} {user.lastName}
                </strong>
              </div>
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Email Address
                </span>
                <strong className="text-ink break-all">{user.email}</strong>
              </div>
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Phone Number
                </span>
                <strong className="text-ink">{user.phoneNumber || 'Not provided'}</strong>
              </div>
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Home Address
                </span>
                <strong className="text-ink">{user.homeAddress || 'Not provided'}</strong>
              </div>
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Next of Kin
                </span>
                <strong className="text-ink">
                  {user.nextOfKinName || 'Not provided'}
                  {user.nextOfKinRelationship ? ` (${user.nextOfKinRelationship})` : ''}
                </strong>
                {user.nextOfKinPhone && (
                  <span className="block text-[12px] text-[#68736d]">{user.nextOfKinPhone}</span>
                )}
              </div>
              <div>
                <span className="text-[11px] text-[#7a847f] font-bold uppercase block">
                  Referral Code
                </span>
                <strong className="text-ink font-mono">{user.referralCode || 'None'}</strong>
              </div>

              {(user.nationalIdUrl || user.utilityBillUrl) && (
                <div className="sm:col-span-2 pt-[10px] border-t border-black/5 flex gap-[12px] flex-wrap">
                  {user.nationalIdUrl && (
                    <a
                      href={user.nationalIdUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] font-bold text-[#008b45] hover:underline"
                    >
                      View National ID &rarr;
                    </a>
                  )}
                  {user.utilityBillUrl && (
                    <a
                      href={user.utilityBillUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] font-bold text-[#008b45] hover:underline"
                    >
                      View Utility Bill &rarr;
                    </a>
                  )}
                </div>
              )}

              <div className="sm:col-span-2 pt-[12px] border-t border-black/5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => handleCopyClaimLink(true)}
                  disabled={loading}
                  className="text-[12px] font-bold text-[#008b45] hover:underline"
                >
                  Send &ldquo;Claim Account&rdquo; Email
                </button>
                <button
                  type="button"
                  onClick={handleDeleteCustomer}
                  disabled={loading}
                  className="text-[12px] font-bold text-[#e53935] hover:underline"
                >
                  Delete Customer Account
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TRANSACTIONS SECTION */}
      {(activeTab === 'overview' || activeTab === 'transactions') && (
        <div className="bg-white rounded-[24px] border border-black/5 shadow-sm overflow-hidden">
          <div className="p-[20px_24px] border-b border-black/5 bg-[#fcfdfc] flex justify-between items-center">
            <div>
              <h3 className="font-manrope text-[16px] font-bold text-ink">Transaction History</h3>
              <p className="text-[12px] text-[#68736d]">
                All deposits, investments, payouts, commissions, and withdrawals for this user.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsWalletModalOpen(true)}
              className="px-[14px] py-[7px] bg-[#f4f7f5] hover:bg-[#008b45] text-ink hover:text-white text-[12px] font-bold rounded-full transition-colors"
            >
              + Adjust Wallet
            </button>
          </div>

          <div className="divide-y divide-black/5">
            {(!user.transactions || user.transactions.length === 0) ? (
              <div className="p-[30px] text-center text-[13px] text-[#68736d]">
                No transactions recorded for this customer yet.
              </div>
            ) : (
              user.transactions.map((tx: any) => (
                <div
                  key={tx.id}
                  className="p-[16px_24px] flex flex-col sm:flex-row sm:items-center justify-between gap-[12px] hover:bg-[#fcfdfc]"
                >
                  <div>
                    <div className="flex items-center gap-[8px]">
                      <strong className="text-[14px] text-ink capitalize">
                        {(tx.type || '').replace(/_/g, ' ')}
                      </strong>
                      <span
                        className={`px-[8px] py-[2px] rounded-full text-[10px] font-bold uppercase ${
                          tx.status === 'success'
                            ? 'bg-[#eef3ef] text-[#008b45]'
                            : tx.status === 'pending'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-[#fdeeee] text-[#e53935]'
                        }`}
                      >
                        {tx.status}
                      </span>
                    </div>
                    <div className="text-[12px] text-[#68736d] font-mono mt-[2px]">
                      {tx.reference} • {new Date(tx.date).toLocaleString()}
                    </div>
                  </div>

                  <div className="flex items-center gap-[12px]">
                    <strong className="text-[15px] font-manrope font-bold text-ink">
                      {formatCurrency(tx.amount)}
                    </strong>
                    {tx.status === 'pending' && (
                      <div className="flex items-center gap-[6px]">
                        <button
                          type="button"
                          onClick={() => handleApproveTx(tx.id)}
                          disabled={loading}
                          className="px-[12px] py-[5px] bg-[#008b45] text-white text-[11px] font-bold rounded-full hover:bg-[#007339]"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRejectTx(tx.id)}
                          disabled={loading}
                          className="px-[10px] py-[5px] bg-[#fdeeee] text-[#e53935] text-[11px] font-bold rounded-full hover:bg-red-100"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* MODAL 1: EDIT CUSTOMER PROFILE, KYC & NEXT OF KIN */}
      {isEditProfileOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[600px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Edit Customer Profile &amp; KYC
              </h2>
              <button
                type="button"
                onClick={() => setIsEditProfileOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center hover:bg-[#eef3ef]"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleSaveProfile} className="overflow-y-auto p-[25px] space-y-[16px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-[14px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">First Name</label>
                  <input
                    name="firstName"
                    defaultValue={user.firstName}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Last Name</label>
                  <input
                    name="lastName"
                    defaultValue={user.lastName}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Email</label>
                  <input
                    name="email"
                    type="email"
                    defaultValue={user.email}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Phone Number
                  </label>
                  <input
                    name="phoneNumber"
                    defaultValue={user.phoneNumber || ''}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Home Address
                  </label>
                  <input
                    name="homeAddress"
                    defaultValue={user.homeAddress || ''}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">KYC Status</label>
                  <select
                    name="kycStatus"
                    defaultValue={user.kycStatus || 'unverified'}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="unverified">Unverified</option>
                    <option value="pending">Pending Review</option>
                    <option value="verified">Verified</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Referral Code
                  </label>
                  <input
                    name="referralCode"
                    defaultValue={user.referralCode || ''}
                    placeholder="Optional referral code"
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Referred By (Sales Agent / Referrer)
                  </label>
                  <select
                    name="referredById"
                    defaultValue={user.referredById || ''}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="">-- Direct Signup (No Referrer) --</option>
                    {allUsers
                      .filter((u: any) => u.id !== user.id)
                      .map((u: any) => (
                        <option key={u.id} value={u.id}>
                          {u.firstName} {u.lastName} ({u.email}){' '}
                          {u.role === 'sales' ? '[Sales Agent]' : ''}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="pt-[12px] border-t border-black/5">
                <h4 className="text-[12px] font-bold uppercase tracking-wider text-[#7a847f] mb-[10px]">
                  Next of Kin Details
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-[14px]">
                  <div>
                    <label className="block text-[12px] font-bold text-ink mb-[5px]">
                      Next of Kin Name
                    </label>
                    <input
                      name="nextOfKinName"
                      defaultValue={user.nextOfKinName || ''}
                      className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-bold text-ink mb-[5px]">
                      Relationship
                    </label>
                    <input
                      name="nextOfKinRelationship"
                      defaultValue={user.nextOfKinRelationship || ''}
                      className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-bold text-ink mb-[5px]">
                      Next of Kin Phone
                    </label>
                    <input
                      name="nextOfKinPhone"
                      defaultValue={user.nextOfKinPhone || ''}
                      className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-bold text-ink mb-[5px]">
                      Next of Kin Email
                    </label>
                    <input
                      name="nextOfKinEmail"
                      defaultValue={user.nextOfKinEmail || ''}
                      className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-[10px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsEditProfileOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339] disabled:opacity-50"
                >
                  {loading ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ADD / UPDATE BANK ACCOUNT */}
      {isBankModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[460px] shadow-2xl overflow-hidden">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Save Customer Bank Account
              </h2>
              <button
                type="button"
                onClick={() => setIsBankModalOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleSaveBank} className="p-[25px] space-y-[16px]">
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">Bank Name</label>
                <input
                  name="bankName"
                  defaultValue={displayBankName}
                  placeholder="e.g. GTBank, Zenith Bank, Moniepoint, OPay"
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">
                  10-Digit Account Number
                </label>
                <input
                  name="accountNumber"
                  defaultValue={displayAccountNumber}
                  placeholder="e.g. 0123456789"
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[14px] font-mono border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">
                  Account Name
                </label>
                <input
                  name="accountName"
                  defaultValue={displayAccountName}
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>
              <div className="pt-[8px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsBankModalOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339]"
                >
                  {loading ? 'Saving...' : 'Save Bank Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: ASSIGN NEW INVESTMENT */}
      {isAssignHoldingOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[480px] shadow-2xl overflow-hidden">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Assign Investment to {user.firstName}
              </h2>
              <button
                type="button"
                onClick={() => setIsAssignHoldingOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleAssignHolding} className="p-[25px] space-y-[16px]">
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">
                  Select Opportunity
                </label>
                <select
                  name="opportunityId"
                  value={selectedOppId}
                  onChange={e => setSelectedOppId(e.target.value)}
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                >
                  <option value="">-- Choose an opportunity --</option>
                  {opportunities.map((o: any) => (
                    <option key={o.id} value={o.id}>
                      {o.title}
                    </option>
                  ))}
                </select>
              </div>

              {returnPlans.length > 0 && (
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Return Plan (For Commodities)
                  </label>
                  <select
                    name="planId"
                    className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="">-- Default / Standard --</option>
                    {returnPlans.map((p: any) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.ratePercent}%)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Amount Paid (₦)
                  </label>
                  <input
                    name="amountPaid"
                    type="number"
                    step="0.01"
                    required
                    placeholder="100000"
                    className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Units</label>
                  <input
                    name="units"
                    type="number"
                    step="0.01"
                    defaultValue="1"
                    required
                    className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
              </div>

              <div className="p-3 bg-[#f0fdf4] border border-[#bbf7d0] rounded-[12px] space-y-3">
                <div className="text-[12px] font-bold text-[#166534] uppercase tracking-wider">
                  Land Conveyancing &amp; Deed Controls (For Land Assets)
                </div>
                <div className="grid grid-cols-2 gap-[10px]">
                  <div>
                    <label className="block text-[11px] font-bold text-ink mb-[3px]">
                      Plot Designation
                    </label>
                    <input
                      name="plotNumber"
                      type="text"
                      placeholder="e.g. Plot 4, Block C"
                      className="w-full h-[40px] bg-white rounded-[8px] px-[12px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-ink mb-[3px]">
                      Payment Status
                    </label>
                    <select
                      name="paymentStatus"
                      defaultValue="paid_in_full"
                      className="w-full h-[40px] bg-white rounded-[8px] px-[10px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                    >
                      <option value="paid_in_full">Paid in Full (Issues Deed)</option>
                      <option value="installment">Installment (Holds Deed)</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-ink mb-[3px]">
                    Total Agreed Contract Price (₦)
                  </label>
                  <input
                    name="totalContractPrice"
                    type="number"
                    step="0.01"
                    placeholder="Leave empty to use Amount Paid"
                    className="w-full h-[40px] bg-white rounded-[8px] px-[12px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                  <p className="text-[10px] text-[#64748b] mt-1">
                    When installment is active, the Deed of Assignment is held until 100% full payment is recorded.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">
                  Date Acquired
                </label>
                <input
                  name="dateAcquired"
                  type="date"
                  defaultValue={new Date().toISOString().split('T')[0]}
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>

              {user.walletBalance > 0 && (
                <label className="flex items-start gap-[10px] p-[12px] bg-[#f0fdf4] border border-[#bbf7d0] rounded-[12px] cursor-pointer">
                  <input
                    type="checkbox"
                    name="deductFromWallet"
                    className="mt-[3px] accent-[#008b45]"
                  />
                  <span className="text-[12px] text-[#166534]">
                    <strong>Deduct from Customer Wallet Balance</strong> (Available: {formatCurrency(user.walletBalance)}).
                    Check this if the customer deposited funds into their wallet to pay for this asset.
                  </span>
                </label>
              )}

              <div className="pt-[8px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsAssignHoldingOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339]"
                >
                  {loading ? 'Assigning...' : 'Assign & Generate Docs'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: EDIT EXISTING HOLDING */}
      {editingHolding && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[480px] shadow-2xl overflow-hidden">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Edit Holding Details
              </h2>
              <button
                type="button"
                onClick={() => setEditingHolding(null)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleEditHolding} className="p-[25px] space-y-[15px]">
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">Opportunity</label>
                <select
                  name="opportunityId"
                  defaultValue={editingHolding.opportunityId}
                  className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                >
                  {opportunities.map((o: any) => (
                    <option key={o.id} value={o.id}>
                      {o.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Total Amount (₦)
                  </label>
                  <input
                    name="totalAmount"
                    type="number"
                    step="0.01"
                    defaultValue={editingHolding.totalAmount}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Units</label>
                  <input
                    name="units"
                    type="number"
                    step="0.01"
                    defaultValue={editingHolding.units}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Date Acquired
                  </label>
                  <input
                    name="dateAcquired"
                    type="date"
                    defaultValue={
                      editingHolding.dateAcquired
                        ? new Date(editingHolding.dateAcquired).toISOString().split('T')[0]
                        : ''
                    }
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Status</label>
                  <select
                    name="status"
                    defaultValue={editingHolding.status}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="active">Active</option>
                    <option value="pending">Pending</option>
                    <option value="completed">Completed</option>
                    <option value="matured">Matured</option>
                  </select>
                </div>
              </div>

              {/* Land Conveyancing Controls */}
              <div className="p-3 bg-[#f0fdf4] border border-[#bbf7d0] rounded-[12px] space-y-3">
                <div className="text-[12px] font-bold text-[#166534] uppercase tracking-wider">
                  Land Conveyancing &amp; Deed Controls (For Land Assets)
                </div>
                <div className="grid grid-cols-2 gap-[10px]">
                  <div>
                    <label className="block text-[11px] font-bold text-ink mb-[3px]">
                      Plot Designation
                    </label>
                    <input
                      name="plotNumber"
                      type="text"
                      defaultValue={editingHolding.plotNumber || ''}
                      placeholder="e.g. Plot 4, Block C"
                      className="w-full h-[40px] bg-white rounded-[8px] px-[12px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-ink mb-[3px]">
                      Payment Status
                    </label>
                    <select
                      name="paymentStatus"
                      defaultValue={editingHolding.paymentStatus || 'paid_in_full'}
                      className="w-full h-[40px] bg-white rounded-[8px] px-[10px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                    >
                      <option value="paid_in_full">Paid in Full (Issues Deed)</option>
                      <option value="installment">Installment (Holds Deed)</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-ink mb-[3px]">
                    Total Agreed Contract Price (₦)
                  </label>
                  <input
                    name="totalContractPrice"
                    type="number"
                    step="0.01"
                    defaultValue={editingHolding.totalContractPrice || editingHolding.totalAmount || ''}
                    placeholder="Total contract price"
                    className="w-full h-[40px] bg-white rounded-[8px] px-[12px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                  <p className="text-[10px] text-[#64748b] mt-1">
                    When marked as Paid in Full, the standard 6-Page Deed of Assignment is immediately unlocked.
                  </p>
                </div>
              </div>

              {returnPlans.length > 0 && (
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Return Plan
                  </label>
                  <select
                    name="planId"
                    defaultValue={editingHolding.planId || ''}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="">-- Keep Existing Plan --</option>
                    {returnPlans.map((p: any) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.ratePercent}%)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="flex items-start gap-[10px] p-[12px] bg-[#f7f9f7] rounded-[12px] cursor-pointer">
                <input
                  type="checkbox"
                  name="recalculatePayouts"
                  className="mt-[3px] accent-[#008b45]"
                />
                <span className="text-[12px] text-[#4a554f]">
                  <strong>Regenerate pending payout schedule</strong> based on the updated amount, date, and return plan. (Paid payouts will not be touched.)
                </span>
              </label>

              <div className="pt-[8px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setEditingHolding(null)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339]"
                >
                  {loading ? 'Updating...' : 'Save Holding'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: ADJUST WALLET BALANCE */}
      {isWalletModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[440px] shadow-2xl overflow-hidden">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Adjust Wallet Balance
              </h2>
              <button
                type="button"
                onClick={() => setIsWalletModalOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleAdjustWallet} className="p-[25px] space-y-[15px]">
              <div className="flex bg-[#f4f7f5] p-[4px] rounded-full">
                <button
                  type="button"
                  onClick={() => setWalletMode('credit')}
                  className={`flex-1 py-[8px] rounded-full text-[12px] font-bold transition-colors ${
                    walletMode === 'credit' ? 'bg-[#008b45] text-white' : 'text-[#68736d]'
                  }`}
                >
                  + Credit Wallet
                </button>
                <button
                  type="button"
                  onClick={() => setWalletMode('deduct')}
                  className={`flex-1 py-[8px] rounded-full text-[12px] font-bold transition-colors ${
                    walletMode === 'deduct' ? 'bg-red-600 text-white' : 'text-[#68736d]'
                  }`}
                >
                  - Deduct / Reconcile
                </button>
              </div>

              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">Amount (₦)</label>
                <input
                  name="amount"
                  type="number"
                  step="0.01"
                  required
                  placeholder="50000"
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[14px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">
                  Reason / Note
                </label>
                <input
                  name="reason"
                  defaultValue={
                    walletMode === 'credit'
                      ? 'Manual wallet credit'
                      : 'Settled directly via bank transfer'
                  }
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>

              <label className="flex items-center gap-[10px] text-[12px] text-ink cursor-pointer">
                <input
                  type="checkbox"
                  name="notifyUser"
                  defaultChecked
                  className="accent-[#008b45]"
                />
                Send in-app &amp; email notification to {user.firstName}
              </label>

              <div className="pt-[8px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsWalletModalOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className={`flex-1 py-[12px] text-white font-bold rounded-full text-[13px] ${
                    walletMode === 'credit'
                      ? 'bg-[#008b45] hover:bg-[#007339]'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {loading ? 'Processing...' : 'Confirm Adjustment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 6: ADD CUSTOM PAYOUT */}
      {isAddPayoutOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[20px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[440px] shadow-2xl overflow-hidden">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc]">
              <h2 className="font-manrope text-[18px] font-bold text-ink">
                Schedule Custom Payout
              </h2>
              <button
                type="button"
                onClick={() => setIsAddPayoutOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center"
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleAddCustomPayout} className="p-[25px] space-y-[15px]">
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">Holding</label>
                <select
                  name="holdingId"
                  required
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                >
                  {(user.holdings || []).map((h: any) => (
                    <option key={h.id} value={h.id}>
                      {h.opportunity?.title} ({formatCurrency(h.totalAmount)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Amount (₦)
                  </label>
                  <input
                    name="amount"
                    type="number"
                    step="0.01"
                    required
                    placeholder="10000"
                    className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">Type</label>
                  <select
                    name="type"
                    className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    <option value="ROI">ROI</option>
                    <option value="DIVIDEND">DIVIDEND</option>
                    <option value="PRINCIPAL_RETURN">PRINCIPAL RETURN</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[12px] font-bold text-ink mb-[5px]">Due Date</label>
                <input
                  name="dueDate"
                  type="date"
                  required
                  defaultValue={new Date().toISOString().split('T')[0]}
                  className="w-full h-[46px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                />
              </div>
              <div className="pt-[8px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsAddPayoutOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339]"
                >
                  {loading ? 'Saving...' : 'Schedule Payout'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 7: ROLLOVER, COMPOUND & TOP-UP */}
      {isRolloverOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-[16px] animate-fade-in">
          <div className="bg-white rounded-[24px] w-full max-w-[600px] max-h-[90vh] shadow-2xl overflow-hidden flex flex-col">
            <div className="p-[20px_25px] border-b border-black/5 flex justify-between items-center bg-[#fcfdfc] shrink-0">
              <div>
                <h2 className="font-manrope text-[18px] font-bold text-ink">
                  Rollover, Compound &amp; Top-Up
                </h2>
                <p className="text-[12px] text-[#68736d]">
                  Combine rolled holdings, wallet returns, and fresh bank deposits into one clean cycle for {user.firstName}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsRolloverOpen(false)}
                className="w-[32px] h-[32px] bg-[#f7f9f7] rounded-full flex items-center justify-center shrink-0"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleRolloverSubmit} className="p-[22px_25px] space-y-[18px] overflow-y-auto">
              {/* Source 1: Existing Holdings to Roll Over */}
              <div>
                <div className="flex items-center justify-between mb-[8px]">
                  <label className="text-[12px] font-bold text-ink uppercase tracking-wider">
                    1. Existing Active Holdings to Roll Over
                  </label>
                  {activeHoldingsList.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setRolloverUnitsTouched(false);
                        setRolloverHoldingIds(
                          rolloverHoldingIds.length === activeHoldingsList.length
                            ? []
                            : activeHoldingsList.map((h: any) => h.id)
                        );
                      }}
                      className="text-[11px] font-bold text-[#008b45] hover:underline"
                    >
                      {rolloverHoldingIds.length === activeHoldingsList.length
                        ? 'Clear All'
                        : `Select All (${activeHoldingsList.length})`}
                    </button>
                  )}
                </div>

                {activeHoldingsList.length === 0 ? (
                  <div className="p-[12px] bg-[#f7f9f7] rounded-[12px] text-[12px] text-[#68736d]">
                    No active holdings to roll over. You can still combine wallet returns and/or a fresh deposit below.
                  </div>
                ) : (
                  <div className="space-y-[8px] max-h-[180px] overflow-y-auto pr-[2px]">
                    {activeHoldingsList.map((h: any) => {
                      const checked = rolloverHoldingIds.includes(h.id);
                      return (
                        <label
                          key={h.id}
                          className={`flex items-center justify-between gap-[10px] p-[10px_14px] rounded-[12px] border cursor-pointer transition-colors ${
                            checked
                              ? 'bg-[#f0fdf4] border-[#008b45]'
                              : 'bg-[#f7f9f7] border-black/5 hover:border-black/15'
                          }`}
                        >
                          <div className="flex items-center gap-[10px] min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRolloverHolding(h.id)}
                              className="w-4 h-4 accent-[#008b45] shrink-0"
                            />
                            <div className="min-w-0">
                              <strong className="block text-[13px] text-ink truncate">
                                {h.opportunity?.title || 'Holding'}
                              </strong>
                              <span className="text-[11px] text-[#68736d] block truncate">
                                {h.planName || 'Standard'} {h.ratePercent ? `(${h.ratePercent}%)` : ''} • Acquired{' '}
                                {new Date(h.dateAcquired).toLocaleDateString()}
                              </span>
                            </div>
                          </div>
                          <strong className="text-[13px] font-manrope font-bold text-[#008b45] shrink-0">
                            {formatCurrency(h.totalAmount)}
                          </strong>
                        </label>
                      );
                    })}
                  </div>
                )}
                {rolloverHoldingIds.length > 0 && (
                  <p className="text-[11px] text-[#68736d] mt-[6px]">
                    Selected holdings will be marked <strong>Completed</strong> and their future pending payouts will be <strong>Cancelled</strong> so they never double-pay. Past paid payouts remain intact.
                  </p>
                )}
              </div>

              {/* Source 2 & 3: Wallet Compounding & Fresh Bank Top-Up */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-[14px]">
                <div>
                  <div className="flex items-center justify-between mb-[5px]">
                    <label className="text-[12px] font-bold text-ink">
                      2. Wallet Returns to Add (₦)
                    </label>
                    {user.walletBalance > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setRolloverUnitsTouched(false);
                          setRolloverWalletAmount(String(user.walletBalance));
                        }}
                        className="text-[11px] font-bold text-[#008b45] hover:underline"
                      >
                        Use Full ({formatCurrency(user.walletBalance)})
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    min="0"
                    max={user.walletBalance || 0}
                    step="0.01"
                    value={rolloverWalletAmount}
                    onChange={e => {
                      setRolloverUnitsTouched(false);
                      setRolloverWalletAmount(e.target.value);
                    }}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                  <span className="text-[10px] text-[#68736d] mt-[3px] block">
                    Available wallet balance: {formatCurrency(user.walletBalance || 0)}
                  </span>
                </div>

                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    3. Fresh Bank Deposit Top-Up (₦)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={rolloverFreshAmount}
                    onChange={e => {
                      setRolloverUnitsTouched(false);
                      setRolloverFreshAmount(e.target.value);
                    }}
                    placeholder="280000"
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                  <span className="text-[10px] text-[#68736d] mt-[3px] block">
                    Only this fresh amount counts as new bank cash inflow.
                  </span>
                </div>
              </div>

              {rolloverFreshNum > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-[12px] items-center bg-[#f7f9f7] p-[12px] rounded-[12px] border border-black/5">
                  <div>
                    <label className="block text-[11px] font-bold text-ink mb-[4px]">
                      Bank Transfer Reference (Optional)
                    </label>
                    <input
                      type="text"
                      value={rolloverBankRef}
                      onChange={e => setRolloverBankRef(e.target.value)}
                      placeholder="e.g. MONIE-84920"
                      className="w-full h-[38px] bg-white rounded-[8px] px-[12px] text-[12px] border border-black/10 outline-none focus:border-[#008b45]"
                    />
                  </div>
                  <label className="flex items-start gap-[8px] text-[11px] text-[#4a554f] cursor-pointer pt-[14px]">
                    <input
                      type="checkbox"
                      checked={rolloverTriggerComm}
                      onChange={e => setRolloverTriggerComm(e.target.checked)}
                      className="mt-[2px] accent-[#008b45]"
                    />
                    <span>
                      Trigger sales agent commission on <strong>fresh cash ({formatCurrency(rolloverFreshNum)})</strong> only.
                    </span>
                  </label>
                </div>
              )}

              {/* Live Consolidated Total Card */}
              <div className="bg-[#102218] text-white rounded-[16px] p-[16px_18px] space-y-[8px]">
                <div className="flex flex-wrap items-center justify-between gap-[10px]">
                  <div>
                    <span className="text-[10px] uppercase tracking-wider font-bold text-[#a6baa9] block">
                      New Consolidated Cycle Capital
                    </span>
                    <strong className="font-manrope text-[26px] font-extrabold text-[#a9e7bd] leading-none">
                      {formatCurrency(rolloverTotalCapital)}
                    </strong>
                  </div>
                  {rolloverTargetOpp?.category === 'farm' && rolloverTargetPlan && rolloverTotalCapital > 0 && (
                    <div className="text-right">
                      <span className="text-[10px] uppercase tracking-wider font-bold text-[#a6baa9] block">
                        Scheduled Payout ({rolloverTargetPlan.name})
                      </span>
                      <strong className="font-manrope text-[16px] font-bold text-white">
                        {formatCurrency(rolloverTotalCapital * (rolloverTargetPlan.ratePercent / 100))} /{' '}
                        {rolloverTargetPlan.intervalMonths === 1
                          ? 'mo'
                          : `${rolloverTargetPlan.intervalMonths} mos`}
                      </strong>
                    </div>
                  )}
                </div>
                <div className="text-[11px] text-[#a6baa9] pt-[6px] border-t border-white/10 flex flex-wrap gap-x-[14px] gap-y-[4px]">
                  <span>Rolled: <strong className="text-white">{formatCurrency(rolloverRolledPrincipal)}</strong></span>
                  <span>Wallet: <strong className="text-white">{formatCurrency(rolloverWalletNum)}</strong></span>
                  <span>Fresh Top-Up: <strong className="text-white">{formatCurrency(rolloverFreshNum)}</strong></span>
                </div>
              </div>

              {/* Step 4: Target Investment & Return Plan */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Target Opportunity
                  </label>
                  <select
                    value={rolloverOppId}
                    onChange={e => {
                      setRolloverUnitsTouched(false);
                      setRolloverOppId(e.target.value);
                    }}
                    required
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  >
                    {opportunities.map((o: any) => (
                      <option key={o.id} value={o.id}>
                        {o.title}
                      </option>
                    ))}
                  </select>
                </div>

                {rolloverTargetOpp?.category === 'farm' && returnPlans.length > 0 && (
                  <div>
                    <label className="block text-[12px] font-bold text-ink mb-[5px]">
                      New Return Plan
                    </label>
                    <select
                      value={rolloverPlanId}
                      onChange={e => setRolloverPlanId(e.target.value)}
                      required
                      className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                    >
                      {returnPlans.map((p: any) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.ratePercent}% every {p.intervalMonths === 1 ? 'month' : `${p.intervalMonths} months`})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    Units / Slots
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={rolloverUnits}
                    onChange={e => {
                      setRolloverUnitsTouched(true);
                      setRolloverUnits(e.target.value);
                    }}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-bold text-ink mb-[5px]">
                    New Cycle Start Date
                  </label>
                  <input
                    type="date"
                    required
                    value={rolloverStartDate}
                    onChange={e => setRolloverStartDate(e.target.value)}
                    className="w-full h-[44px] bg-[#f7f9f7] rounded-[10px] px-[14px] text-[13px] border border-black/10 outline-none focus:border-[#008b45]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-[10px] text-[12px] text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={rolloverNotify}
                  onChange={e => setRolloverNotify(e.target.checked)}
                  className="accent-[#008b45]"
                />
                <span>Send rollover &amp; new cycle confirmation email + dashboard notification to customer</span>
              </label>

              <div className="pt-[6px] flex gap-[10px]">
                <button
                  type="button"
                  onClick={() => setIsRolloverOpen(false)}
                  className="flex-1 py-[12px] bg-white border border-black/10 text-ink font-bold rounded-full text-[13px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading || rolloverTotalCapital <= 0}
                  className="flex-1 py-[12px] bg-[#008b45] text-white font-bold rounded-full text-[13px] hover:bg-[#007339] disabled:opacity-50"
                >
                  {loading
                    ? 'Processing Rollover...'
                    : `Confirm Rollover (${formatCurrency(rolloverTotalCapital)})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
