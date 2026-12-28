'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Add as AddIcon, Refresh as RefreshIcon } from '@/components/icons';
import { Alert, Button, Input, Select, Spinner } from '@/components/ui';
import { PlatformIcon, getPlatformColor } from '@/config/platforms';
import api from '@/services/api';
import toast from '@/utils/toast';

export interface PinterestBoard {
  id: string;
  name: string;
  description?: string;
  privacy?: string;
}

interface PinterestBoardSelectorProps {
  accountId: string;
  accountName?: string;
  value: string;
  onChange: (boardId: string) => void;
  /** Initial boards already cached on the social account metadata, if any. */
  cachedBoards?: PinterestBoard[];
  defaultBoardId?: string;
  className?: string;
}

export function PinterestBoardSelector({
  accountId,
  accountName,
  value,
  onChange,
  cachedBoards,
  defaultBoardId,
  className = 'mb-4',
}: PinterestBoardSelectorProps) {
  const [boards, setBoards] = useState<PinterestBoard[]>(cachedBoards || []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardDescription, setNewBoardDescription] = useState('');
  const [creating, setCreating] = useState(false);

  const fetchBoards = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPinterestBoards(accountId);
      const loaded: PinterestBoard[] = res.data?.boards || [];
      const fallbackDefault: string =
        res.data?.defaultBoardId || loaded[0]?.id || '';
      setBoards(loaded);
      if (!value || !loaded.some((b) => b.id === value)) {
        if (fallbackDefault) onChange(fallbackDefault);
      }
    } catch (err: any) {
      setError(
        err.response?.data?.message || 'Could not load Pinterest boards.',
      );
    } finally {
      setLoading(false);
    }
  }, [accountId, onChange, value]);

  useEffect(() => {
    // Seed immediately from cached metadata while fetching fresh boards from Pinterest.
    if (cachedBoards?.length && boards.length === 0) {
      setBoards(cachedBoards);
      if (!value) {
        const initial = defaultBoardId || cachedBoards[0]?.id || '';
        if (initial) onChange(initial);
      }
    }
    fetchBoards();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  const handleCreateBoard = async () => {
    const trimmed = newBoardName.trim();
    if (!trimmed) {
      toast.warning('Enter a board name first.');
      return;
    }

    setCreating(true);
    setError(null);
    try {
      const res = await api.createPinterestBoard(accountId, {
        name: trimmed,
        description: newBoardDescription.trim() || undefined,
        privacy: 'PUBLIC',
      });
      const created: PinterestBoard = res.data;
      if (created?.id) {
        setBoards((prev) => [created, ...prev.filter((b) => b.id !== created.id)]);
        onChange(created.id);
        setNewBoardName('');
        setNewBoardDescription('');
        setCreatingOpen(false);
        toast.success(`Board "${created.name}" created on Pinterest.`);
      }
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Failed to create Pinterest board';
      setError(msg);
      toast.error(msg);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className={`${className} rounded-xl border border-border bg-surface-muted/40 p-3.5`}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <PlatformIcon
            platform="pinterest"
            sx={{ fontSize: 16, color: getPlatformColor('pinterest') }}
          />
          <span className="truncate text-xs font-semibold text-text">
            Pinterest board{accountName ? ` · ${accountName}` : ''}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={fetchBoards}
            title="Refresh boards from Pinterest"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-text disabled:opacity-50"
          >
            {loading ? <Spinner className="size-3" /> : <RefreshIcon sx={{ fontSize: 13 }} />}
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setCreatingOpen((v) => !v)}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline"
          >
            <AddIcon sx={{ fontSize: 13 }} />
            {creatingOpen ? 'Cancel' : 'New board'}
          </button>
        </div>
      </div>

      {error && (
        <Alert tone="danger" className="mb-2.5" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {boards.length > 0 ? (
        <Select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={loading}
          hint="Choose which Pinterest board this Pin will be saved to."
        >
          {boards.map((board) => (
            <option key={board.id} value={board.id}>
              {board.name}
              {board.privacy && board.privacy !== 'PUBLIC' ? ` (${board.privacy.toLowerCase()})` : ''}
            </option>
          ))}
        </Select>
      ) : loading ? (
        <p className="flex items-center gap-2 py-1 text-xs text-muted">
          <Spinner className="size-3.5" />
          Loading Pinterest boards…
        </p>
      ) : (
        <p className="text-xs text-muted">
          No boards found on this Pinterest account yet. Click <strong>New board</strong> to create one.
        </p>
      )}

      {creatingOpen && (
        <div className="mt-3 space-y-2.5 rounded-lg border border-border bg-surface p-3">
          <Input
            label="New board name"
            placeholder="e.g. Wedding Inspiration"
            value={newBoardName}
            onChange={(e) => setNewBoardName(e.target.value)}
            disabled={creating}
          />
          <Input
            label="Description (optional)"
            placeholder="What kind of Pins belong on this board?"
            value={newBoardDescription}
            onChange={(e) => setNewBoardDescription(e.target.value)}
            disabled={creating}
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setCreatingOpen(false)}
              disabled={creating}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={creating}
              disabled={!newBoardName.trim()}
              onClick={handleCreateBoard}
            >
              Create board
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
