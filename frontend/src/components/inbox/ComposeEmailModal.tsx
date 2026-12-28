'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/services/api';
import { Upgrade as UpgradeIcon } from '@/components/icons';
import { Alert, Button, Input, Modal, Select, Textarea } from '@/components/ui';
import type { EmailAccount } from './EmailAccountsModal';
import { SignaturePreview } from './SignatureSocialLinks';

const TONES = [
  { id: 'friendly', label: 'Friendly' },
  { id: 'professional', label: 'Professional' },
  { id: 'short', label: 'Short' },
  { id: 'persuasive', label: 'Persuasive' },
  { id: 'formal', label: 'Formal' },
];

const errorText = (err: any, fallback: string) => {
  const message = err?.response?.data?.message;
  return Array.isArray(message) ? message.join(', ') : message || fallback;
};

/**
 * Write and send an email, to a lead or anyone. "Write with AI" drafts it from what
 * is known about the lead (company, role, LinkedIn, notes, the chat so far) and says
 * which approach it chose. Sending is charged to the credit balance.
 */
export function ComposeEmailModal({
  open,
  onClose,
  onSent,
  onManageMailboxes,
  lead,
}: {
  open: boolean;
  onClose: () => void;
  onSent?: (result: { threadId: string }) => void;
  /** Opens mailbox settings when none is connected. */
  onManageMailboxes?: () => void;
  lead?: { id: string; name: string; email: string | null } | null;
}) {
  const router = useRouter();
  const [accounts, setAccounts] = useState<EmailAccount[] | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [cost, setCost] = useState(0);
  const [accountId, setAccountId] = useState('');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  const [goal, setGoal] = useState('');
  const [tone, setTone] = useState('friendly');
  const [approach, setApproach] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTo(lead?.email || '');
    setSubject('');
    setText('');
    setGoal('');
    setApproach(null);
    setError(null);
    api
      .getEmailAccounts()
      .then(({ data }) => {
        const active = (data?.accounts || []).filter((a: EmailAccount) => a.isActive);
        setAccounts(active);
        setAllowed(Boolean(data?.allowed));
        setCost(Number(data?.costPerEmail || 0));
        setAccountId((current) => (active.some((a: EmailAccount) => a.id === current) ? current : active[0]?.id || ''));
      })
      .catch((err) => setError(errorText(err, 'Could not load your mailboxes')));
  }, [open, lead?.id, lead?.email]);

  const draft = async () => {
    setDrafting(true);
    setError(null);
    try {
      const { data } = await api.draftEmail({
        leadId: lead?.id,
        accountId: accountId || undefined,
        goal: goal.trim() || undefined,
        tone,
      });
      setSubject(data?.subject || subject);
      setText(data?.text || '');
      setApproach(data?.approach || null);
    } catch (err) {
      setError(errorText(err, 'The AI could not write this email'));
    } finally {
      setDrafting(false);
    }
  };

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const { data } = await api.sendEmail({ accountId, to: to.trim(), subject: subject.trim(), text, leadId: lead?.id });
      onSent?.(data);
      onClose();
    } catch (err) {
      setError(errorText(err, 'The email could not be sent'));
    } finally {
      setSending(false);
    }
  };

  const noMailbox = accounts !== null && accounts.length === 0;
  const selectedAccount = accounts?.find((a) => a.id === accountId) || null;

  return (
    <Modal
      open={open}
      onClose={() => !sending && !drafting && onClose()}
      size="lg"
      title={lead ? `Email ${lead.name}` : 'New email'}
      footer={
        <>
          <span className="mr-auto text-[12px] text-muted">
            {cost > 0 ? `Sending costs ${cost.toFixed(2)} credits` : ''}
          </span>
          <Button onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={send}
            loading={sending}
            disabled={!allowed || noMailbox || !accountId || !to.trim() || !subject.trim() || !text.trim() || drafting}
          >
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {!allowed && (
          <Alert
            tone="info"
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  onClose();
                  router.push('/subscribe');
                }}
              >
                <UpgradeIcon fontSize="small" />
                Upgrade plan
              </Button>
            }
          >
            Email from the inbox is not included in your plan. Upgrade to send email.
          </Alert>
        )}
        {allowed && noMailbox && (
          <Alert tone="info">
            Connect a mailbox first.{' '}
            {onManageMailboxes && (
              <button type="button" className="font-medium text-brand hover:underline" onClick={onManageMailboxes}>
                Connect a mailbox
              </button>
            )}
          </Alert>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="From" value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={!accounts?.length}>
            {(accounts || []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName ? `${a.displayName} <${a.emailAddress}>` : a.emailAddress}
              </option>
            ))}
          </Select>
          <Input label="To" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com" />
        </div>

        {lead && (
          <div className="rounded-lg border border-border bg-surface-muted/40 p-3">
            <div className="mb-2 text-[13px] font-medium text-text">Write with AI</div>
            <div className="grid gap-2 sm:grid-cols-[1fr_150px_auto] sm:items-end">
              <Input
                label="What should this email do?"
                placeholder="Offer a site visit next week"
                value={goal}
                maxLength={1000}
                onChange={(e) => setGoal(e.target.value)}
              />
              <Select label="Tone" value={tone} onChange={(e) => setTone(e.target.value)}>
                {TONES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </Select>
              <Button onClick={draft} loading={drafting} disabled={!allowed}>
                {text ? 'Rewrite' : 'Write it'}
              </Button>
            </div>
            <p className="mt-2 text-[12px] text-subtle">
              Uses the lead&apos;s company, role, LinkedIn and website links, notes and past messages. 1 AI credit.
            </p>
            {approach && (
              <p className="mt-2 text-[13px] text-muted">
                <span className="font-medium text-text">Approach: </span>
                {approach}
              </p>
            )}
          </div>
        )}

        <Input label="Subject" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} />
        <Textarea label="Message" rows={10} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} />
        <p className="text-[12px] text-subtle">Your mailbox signature is added automatically. Replies show up in the inbox.</p>
        {selectedAccount && (
          <SignaturePreview
            signature={selectedAccount.signature || ''}
            links={selectedAccount.signatureLinks || []}
            compact
          />
        )}
      </div>
    </Modal>
  );
}
