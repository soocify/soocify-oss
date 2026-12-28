'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Email } from '@/components/icons';
import api from '@/services/api';
import AuthCard from '@/components/AuthCard';
import { Alert, Button, Input } from '@/components/ui';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Enter the email address you sign in with');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await api.forgotPassword(email.trim());
      // The API answers the same way whether or not the account exists, so the
      // page must not reveal more than that either.
      setSent(true);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Could not send the reset link');
    } finally {
      setLoading(false);
    }
  };

  if (sent) {
    return (
      <AuthCard title="Check your email">
        <Alert tone="success" className="mb-6">
          If <strong>{email}</strong> is registered, a reset link is on its way. It expires in
          an hour.
        </Alert>
        <p className="mb-6 text-sm text-text-muted">
          Nothing arrived? Check your spam folder, or try again with a different address.
        </p>
        <Button fullWidth onClick={() => setSent(false)}>
          Try another email
        </Button>
        <div className="mt-4 text-center">
          <Link href="/login" className="text-sm text-brand hover:underline">
            Back to sign in
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Forgot your password?"
      subtitle="Enter your email address and we'll send you a link to set a new one."
    >
      {error && (
        <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit}>
        <Input
          label="Email"
          type="email"
          autoComplete="email"
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          icon={<Email fontSize="small" />}
          fieldClassName="mb-6"
        />

        <Button type="submit" fullWidth variant="primary" size="lg" loading={loading}>
          Send reset link
        </Button>

        <div className="mt-4 text-center">
          <Link href="/login" className="text-sm text-brand hover:underline">
            Back to sign in
          </Link>
        </div>
      </form>
    </AuthCard>
  );
}
