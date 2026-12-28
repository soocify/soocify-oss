'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { getSession } from '@/services/auth';
import { Alert, Button, Card, CardBody, CardHeader, Loading } from '@/components/ui';

interface RequestInfo {
  clientName: string;
  redirectHost: string;
  redirectUri: string;
  organizationName: string;
  permissions: string[];
}

/**
 * The OAuth consent screen for the MCP server.
 *
 * An assistant such as Claude sends the person here from its "Connect" button.
 * They sign in if they are not already, see which app is asking and for which
 * workspace, and allow or deny. Allowing mints a key the app holds; it appears
 * on the Developer page, where revoking it disconnects the app.
 */
function Consent() {
  const router = useRouter();
  const params = useSearchParams();
  const [info, setInfo] = useState<RequestInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const state = params.get('state') || '';

  useEffect(() => {
    if (!getSession()) {
      const here = `/oauth/authorize?${params.toString()}`;
      router.replace(`/login?next=${encodeURIComponent(here)}`);
      return;
    }

    if (params.get('response_type') && params.get('response_type') !== 'code') {
      setError('This app asked for a kind of sign-in Soocify does not support.');
      return;
    }

    api
      .get('/oauth/authorize-info', { params: { client_id: clientId, redirect_uri: redirectUri } })
      .then((response) => setInfo(response.data as RequestInfo))
      .catch((failure) =>
        setError(
          failure?.response?.status === 403
            ? 'Only a workspace owner or admin can connect apps. Ask one of them to do it.'
            : failure?.response?.data?.message || 'This connection request is not valid. Start again from the app.',
        ),
      );
  }, [clientId, redirectUri, params, router]);

  const allow = async () => {
    setBusy(true);
    try {
      const response = await api.post('/oauth/authorize', {
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: params.get('code_challenge') || '',
        code_challenge_method: params.get('code_challenge_method') || 'S256',
        state: state || undefined,
      });
      window.location.href = (response.data as { redirectUrl: string }).redirectUrl;
    } catch (failure: any) {
      setBusy(false);
      setError(failure?.response?.data?.message || 'Could not connect. Try again from the app.');
    }
  };

  // Only to the address the backend has already checked was registered.
  const deny = () => {
    if (!info) return;
    const target = new URL(info.redirectUri);
    target.searchParams.set('error', 'access_denied');
    if (state) target.searchParams.set('state', state);
    window.location.href = target.toString();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-muted px-4 py-12">
      <Card className="w-full max-w-md">
        {error ? (
          <CardBody>
            <Alert tone="danger" title="Can't connect">
              {error}
            </Alert>
          </CardBody>
        ) : !info ? (
          <CardBody className="py-10">
            <Loading />
          </CardBody>
        ) : (
          <>
            <CardHeader
              title={`Connect ${info.clientName} to Soocify`}
              description={`Workspace: ${info.organizationName}`}
            />
            <CardBody className="space-y-4">
              <p className="text-[13px] text-muted">
                {info.clientName} ({info.redirectHost}) is asking for access. It will be able to:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-text">
                {info.permissions.map((permission) => (
                  <li key={permission}>{permission}</li>
                ))}
              </ul>
              <p className="text-[12px] text-muted">
                You can disconnect it any time by revoking its key on the Developer page.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="secondary" onClick={deny} disabled={busy}>
                  Deny
                </Button>
                <Button variant="primary" onClick={allow} disabled={busy}>
                  {busy ? 'Connecting…' : 'Allow'}
                </Button>
              </div>
            </CardBody>
          </>
        )}
      </Card>
    </main>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Consent />
    </Suspense>
  );
}
