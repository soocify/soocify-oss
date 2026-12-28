'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTourAction } from '@/hooks/useTourAction';
import {
  Alert,
  Button,
  Badge,
  Card,
  CardBody,
  IconButton,
  Input,
  Loading,
  Modal,
  Select,
  Tabs,
  Textarea,
  Tooltip,
} from '@/components/ui';
import {
  Add as AddIcon,
  ContentCopy as CopyIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  Tag as TagIcon,
  RssFeed as RssIcon,
  MusicNote as MusicIcon,
} from '@/components/icons';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { usePermissions } from '@/hooks/usePermissions';
import { useUser } from '@/hooks/useUser';
import TrackSearchDialog from '@/components/media/TrackSearchDialog';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

const HASHTAG_PLATFORMS = [
  'all',
  'tiktok',
  'instagram',
  'linkedin',
  'youtube',
  'twitter',
  'facebook',
  'threads',
  'pinterest',
  'bluesky',
] as const;

interface AgencyClient {
  id: string;
  name: string;
  logoUrl?: string | null;
}

interface HashtagSet {
  id: string;
  name: string;
  hashtags: string[];
  useCount: number;
  clientId?: string | null;
  client?: AgencyClient | null;
  isOverPlanLimit?: boolean;
}

interface HashtagSearchResult {
  tag: string;
  source: 'saved' | 'post' | 'related' | 'suggested';
  count?: number;
  platform?: string;
}

interface Feed {
  id: string;
  name: string;
  url: string;
  template: string;
  categoryId: string | null;
  maxAgeDays: number;
  isActive: boolean;
  lastFetchedAt: string | null;
  lastError: string | null;
  importedCount: number;
  recentItems: number;
}

interface MusicTrack {
  id: string;
  title: string;
  artist: string | null;
  mood: string | null;
  license: string;
  attribution: string | null;
  url: string;
  isOwn: boolean;
}

export default function SourcesPage() {
  const confirm = useConfirm();
  // What this role may do here: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  const { user } = useUser();
  const isAgency = user?.organization?.accountType?.toLowerCase() === 'agency';
  const [tab, setTab] = useState<'feeds' | 'hashtags' | 'music'>('feeds');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [sets, setSets] = useState<HashtagSet[]>([]);
  const [clients, setClients] = useState<AgencyClient[]>([]);
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);

  const [setDialog, setSetDialog] = useState(false);
  const [editingSet, setEditingSet] = useState<HashtagSet | null>(null);
  const [setName, setSetName] = useState('');
  const [setTags, setSetTags] = useState('');
  const [setClientId, setSetClientId] = useState<string>('');
  const [setFilterQuery, setSetFilterQuery] = useState('');
  const [setClientFilter, setSetClientFilter] = useState<string>('all');

  // Hashtag search & discovery
  const [searchQuery, setSearchQuery] = useState('');
  const [searchPlatform, setSearchPlatform] = useState<string>('all');
  const [searchingTags, setSearchingTags] = useState(false);
  const [searchResults, setSearchResults] = useState<HashtagSearchResult[]>([]);
  const [byPlatformResults, setByPlatformResults] = useState<
    Record<string, Array<{ tag: string; source: 'post' | 'suggested'; count?: number }>>
  >({});
  const [selectedDiscovered, setSelectedDiscovered] = useState<string[]>([]);

  // Music that can go behind a generated video. Sits here because it is the same kind
  // of thing as a feed or a hashtag set: something prepared once and drawn on later.
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [trackDialog, setTrackDialog] = useState(false);
  const [stockMusicOpen, setStockMusicOpen] = useState(false);
  const [trackFile, setTrackFile] = useState<File | null>(null);
  const [trackDraft, setTrackDraft] = useState({
    title: '',
    artist: '',
    mood: '',
    license: '',
    attribution: '',
    sourceUrl: '',
  });
  const [uploadingTrack, setUploadingTrack] = useState(false);

  const [feedDialog, setFeedDialog] = useState(false);
  const [feedDraft, setFeedDraft] = useState({
    name: '',
    url: '',
    template: '{title} {link}',
    categoryId: '',
    maxAgeDays: 7,
  });
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);

  // The tour's "add a feed" step opens the feed form on the feeds tab.
  useTourAction('new-feed', () => {
    setTab('feeds');
    setFeedDialog(true);
  });

  /**
   * Add a track.
   *
   * The licence is required by the API and asked for here rather than inferred: whoever
   * uploads has the source page open, and nobody remembers the terms weeks later when a
   * video using it is about to go out.
   */
  const uploadTrack = async () => {
    if (!trackFile || !trackDraft.title.trim() || !trackDraft.license.trim()) {
      setError('A file, a title and the licence are all needed.');
      return;
    }

    try {
      setUploadingTrack(true);
      setError(null);

      const form = new FormData();
      form.append('file', trackFile);
      Object.entries(trackDraft).forEach(([key, value]) => {
        if (value.trim()) form.append(key, value.trim());
      });

      await api.uploadMusicTrack(form);

      setTrackDialog(false);
      setTrackFile(null);
      setTrackDraft({ title: '', artist: '', mood: '', license: '', attribution: '', sourceUrl: '' });
      setNotice('Track added.');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not add that track');
    } finally {
      setUploadingTrack(false);
    }
  };

  const removeTrack = async (track: MusicTrack) => {
    const confirmed = await confirm({
      title: `Remove "${track.title}"?`,
      message:
        'Videos already made with it are unaffected — the track is retired from the picker rather than deleted.',
      confirmLabel: 'Remove',
    });

    if (!confirmed) return;

    await api.deleteMusicTrack(track.id);
    setNotice(`"${track.title}" removed.`);
    await load();
  };

  const load = useCallback(async () => {
    try {
      const [setsRes, feedsRes, categoriesRes, tracksRes, clientsRes] = await Promise.all([
        api.getHashtagSets(),
        api.getFeeds(),
        api.getContentCategories().catch(() => ({ data: [] })),
        api.getMusicTracks().catch(() => ({ data: [] })),
        isAgency ? api.getClients().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
      ]);
      setSets(setsRes.data || []);
      setFeeds(feedsRes.data || []);
      setCategories(categoriesRes.data || []);
      setTracks(tracksRes.data || []);
      if (isAgency) setClients(clientsRes.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load your sources');
    } finally {
      setLoading(false);
    }
  }, [isAgency]);

  useEffect(() => {
    load();
  }, [load]);

  const runHashtagSearch = useCallback(async (q: string, platform: string) => {
    setSearchingTags(true);
    try {
      const res = await api.searchHashtags(q, platform);
      setSearchResults(res.data?.results || []);
      setByPlatformResults(res.data?.byPlatform || {});
    } catch {
      setSearchResults([]);
      setByPlatformResults({});
    } finally {
      setSearchingTags(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'hashtags') return;
    const handle = setTimeout(() => {
      runHashtagSearch(searchQuery, searchPlatform);
    }, 220);
    return () => clearTimeout(handle);
  }, [tab, searchQuery, searchPlatform, runHashtagSearch]);

  const filteredSets = useMemo(() => {
    const q = setFilterQuery.trim().replace(/^#/, '').toLowerCase();
    return sets.filter((s) => {
      if (isAgency && setClientFilter !== 'all') {
        if (setClientFilter === 'agency' && s.clientId) return false;
        if (setClientFilter !== 'agency' && s.clientId !== setClientFilter) return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.hashtags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [sets, setFilterQuery, isAgency, setClientFilter]);

  const openNewSetDialog = (prefillTags?: string[]) => {
    setEditingSet(null);
    setSetName('');
    setSetTags(prefillTags?.length ? prefillTags.map((t) => `#${t}`).join(' ') : '');
    setSetClientId(isAgency && setClientFilter !== 'all' && setClientFilter !== 'agency' ? setClientFilter : '');
    setSetDialog(true);
  };

  const openEditSetDialog = (set: HashtagSet) => {
    setEditingSet(set);
    setSetName(set.name);
    setSetTags(set.hashtags.map((t) => `#${t}`).join(' '));
    setSetClientId(set.clientId || '');
    setSetDialog(true);
  };

  const copyTags = async (tags: string[], setId?: string) => {
    const text = tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ');
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied ${tags.length} hashtag${tags.length === 1 ? '' : 's'} to clipboard`);
      setTimeout(() => setNotice(null), 3000);
      if (setId) {
        api.useHashtagSet(setId).then(() => load()).catch(() => {});
      }
    } catch {
      setError('Could not copy to clipboard');
    }
  };

  const saveSet = async () => {
    if (!setName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const parsedTags = setTags.split(/[\s,]+/).filter(Boolean);
      if (editingSet) {
        await api.updateHashtagSet(editingSet.id, {
          name: setName.trim(),
          hashtags: parsedTags,
          ...(isAgency ? { clientId: setClientId || null } : {}),
        });
      } else {
        await api.createHashtagSet({
          name: setName.trim(),
          hashtags: parsedTags,
          ...(isAgency && setClientId ? { clientId: setClientId } : {}),
        });
      }
      setSetDialog(false);
      setEditingSet(null);
      setSetName('');
      setSetTags('');
      setSetClientId('');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save the set');
    } finally {
      setSaving(false);
    }
  };

  const saveFeed = async () => {
    if (!feedDraft.url.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const response = await api.createFeed({
        ...feedDraft,
        categoryId: feedDraft.categoryId || undefined,
      });
      setNotice(`Connected — ${response.data?.itemsFound ?? 0} items in the feed right now`);
      setFeedDialog(false);
      setFeedDraft({ name: '', url: '', template: '{title} {link}', categoryId: '', maxAgeDays: 7 });
      await load();
      setTimeout(() => setNotice(null), 6000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not connect the feed');
    } finally {
      setSaving(false);
    }
  };

  const importNow = async (feed: Feed) => {
    setImporting(feed.id);
    setError(null);
    try {
      const response = await api.importFeedNow(feed.id);
      setNotice(response.data?.message || 'Checked');
      await load();
      setTimeout(() => setNotice(null), 5000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not check the feed');
    } finally {
      setImporting(null);
    }
  };

  const removeSet = async (set: HashtagSet) => {
    if (!(await confirm({
      title: `Delete the "${set.name}" set?`,
      confirmLabel: 'Delete',
      destructive: true,
    }))) return;
    await api.deleteHashtagSet(set.id);
    await load();
  };

  const removeFeed = async (feed: Feed) => {
    if (!(await confirm({
      title: `Disconnect "${feed.name}"?`,
      message: 'Posts it already created stay where they are.',
      confirmLabel: 'Disconnect',
      destructive: true,
    }))) return;
    await api.deleteFeed(feed.id);
    await load();
  };

  return (
    <>
      <div>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Sources</h1>
              <HelpButton topic="sources" />
            </div>
            <p className="text-sm text-text-muted">
              Feeds that keep your queue full, hashtag sets that stay consistent, and music
              for generated videos
            </p>
          </div>
          {(tab === 'feeds'
            ? may('feeds', 'write')
            : tab === 'hashtags'
              ? may('hashtags', 'write')
              : may('posts', 'write')) && (
            <div className="flex items-center gap-2">
              {tab === 'music' && (
                <Button
                  icon={<SearchIcon fontSize="small" />}
                  onClick={() => setStockMusicOpen(true)}
                >
                  Search stock music
                </Button>
              )}
              <Button
                variant="primary"
                icon={<AddIcon fontSize="small" />}
                onClick={() => {
                  if (tab === 'feeds') setFeedDialog(true);
                  else if (tab === 'hashtags') openNewSetDialog();
                  else setTrackDialog(true);
                }}
              >
                {tab === 'feeds'
                  ? 'Connect a feed'
                  : tab === 'hashtags'
                    ? 'New hashtag set'
                    : 'Add music'}
              </Button>
            </div>
          )}
        </div>

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-4" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        <Tabs
          className="mb-6"
          value={tab}
          onChange={(id) => setTab(id as typeof tab)}
          items={[
            { id: 'feeds', label: 'Feeds', icon: <RssIcon fontSize="small" /> },
            { id: 'hashtags', label: 'Hashtag sets', icon: <TagIcon fontSize="small" /> },
            { id: 'music', label: 'Music', icon: <MusicIcon fontSize="small" /> },
          ]}
        />

        {loading ? (
          <div className="py-12 text-center">
            <Loading />
          </div>
        ) : tab === 'feeds' ? (
          feeds.length === 0 ? (
            <Card>
              <CardBody className="py-12 text-center">
                <h2 className="mb-2 text-lg font-semibold text-text">No feeds connected</h2>
                <p className="mb-6 text-sm text-text-muted">
                  Point Soocify at a blog, podcast or YouTube channel and every new item becomes a
                  post — a draft to look over, or straight into a category queue.
                </p>
                {may('feeds', 'write') && (
                  <Button
                    variant="primary"
                    icon={<AddIcon fontSize="small" />}
                    onClick={() => setFeedDialog(true)}
                  >
                    Connect a feed
                  </Button>
                )}
              </CardBody>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {feeds.map((feed) => (
                <Card key={feed.id}>
                  <CardBody>
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-lg font-semibold text-text">{feed.name}</p>
                        <p className="truncate text-xs text-text-muted">{feed.url}</p>
                      </div>
                      {may('feeds', 'update') && (
                      <Tooltip title="Check now">
                        <IconButton
                          label={`Check ${feed.name} now`}
                          onClick={() => importNow(feed)}
                          disabled={importing === feed.id}
                        >
                          <RefreshIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      )}
                      {may('feeds', 'delete') && (
                        <Tooltip title="Disconnect">
                          <IconButton label={`Disconnect ${feed.name}`} onClick={() => removeFeed(feed)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1">
                      <Badge>{feed.importedCount} imported</Badge>
                      <Badge>
                        {feed.categoryId
                          ? `queues into ${
                              categories.find((c) => c.id === feed.categoryId)?.name || 'a category'
                            }`
                          : 'saves as drafts'}
                      </Badge>
                      <Badge>last {feed.maxAgeDays} days</Badge>
                    </div>

                    <p className="mt-3 text-xs text-text-muted">
                      Template: <code>{feed.template}</code>
                    </p>

                    {feed.lastError && (
                      <Alert tone="warning" className="mt-3">
                        {feed.lastError}
                      </Alert>
                    )}
                  </CardBody>
                </Card>
              ))}
            </div>
          )
        ) : tab === 'hashtags' ? (
          <div className="space-y-5">
            {/* Hashtag Search & Discovery */}
            <Card>
              <CardBody>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[15px] font-semibold text-text">Hashtag search & discovery</h2>
                    <p className="text-[12.5px] text-text-muted">
                      Search your saved tags and discover related hashtags to build consistent sets.
                    </p>
                  </div>
                  {selectedDiscovered.length > 0 && (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => copyTags(selectedDiscovered)}
                        icon={<CopyIcon fontSize="small" />}
                      >
                        Copy ({selectedDiscovered.length})
                      </Button>
                      {may('hashtags', 'write') && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => openNewSetDialog(selectedDiscovered)}
                          icon={<AddIcon fontSize="small" />}
                        >
                          Save as set
                        </Button>
                      )}
                      <Button size="sm" onClick={() => setSelectedDiscovered([])}>
                        Clear
                      </Button>
                    </div>
                  )}
                </div>

                <div className="relative mt-3">
                  <SearchIcon
                    fontSize="small"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-subtle"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search hashtags by topic (e.g. marketing, saas, fitness, agency)…"
                    className="h-10 w-full rounded-[10px] border border-border bg-surface pl-9 pr-3 text-sm text-text placeholder:text-text-subtle focus:border-brand focus:outline-none"
                  />
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {HASHTAG_PLATFORMS.map((plat) => {
                    const active = searchPlatform === plat;
                    return (
                      <button
                        key={plat}
                        type="button"
                        onClick={() => setSearchPlatform(plat)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                          active
                            ? 'border-brand bg-brand/15 text-brand'
                            : 'border-border bg-surface text-text-muted hover:text-text'
                        }`}
                      >
                        {plat !== 'all' && (
                          <PlatformIcon
                            platform={plat}
                            sx={{ fontSize: 13, color: getPlatformColor(plat) }}
                          />
                        )}
                        <span>{plat === 'all' ? 'All platforms' : getPlatformName(plat)}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {searchingTags && searchResults.length === 0 ? (
                    <span className="text-xs text-text-muted">Searching hashtags…</span>
                  ) : searchResults.length === 0 ? (
                    <span className="text-xs text-text-muted">
                      Type a keyword above to discover related hashtags.
                    </span>
                  ) : (
                    searchResults.map((item) => {
                      const active = selectedDiscovered.includes(item.tag);
                      return (
                        <button
                          key={item.tag}
                          type="button"
                          onClick={() =>
                            setSelectedDiscovered((prev) =>
                              prev.includes(item.tag)
                                ? prev.filter((t) => t !== item.tag)
                                : [...prev, item.tag],
                            )
                          }
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                            active
                              ? 'border-brand bg-brand/15 text-brand'
                              : 'border-border bg-surface-muted/60 text-text hover:border-border-strong'
                          }`}
                          title={
                            item.source === 'saved'
                              ? 'From your saved sets'
                              : item.source === 'post'
                                ? `Used in your ${item.platform ? getPlatformName(item.platform) : 'social'} posts`
                                : item.source === 'related'
                                  ? 'Co-occurring in your sets'
                                  : 'Suggested related tag'
                          }
                        >
                          {item.platform && (
                            <PlatformIcon
                              platform={item.platform}
                              sx={{ fontSize: 12, color: getPlatformColor(item.platform) }}
                            />
                          )}
                          <span>#{item.tag}</span>
                          {item.source === 'saved' && (
                            <span className="text-[10px] text-text-subtle">saved</span>
                          )}
                          {item.source === 'post' && (
                            <span className="text-[10px] text-text-subtle">
                              {item.count ? `×${item.count}` : 'post'}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {Object.keys(byPlatformResults).length > 0 && (
                  <div className="mt-4 border-t border-border pt-3">
                    <p className="mb-2 text-xs font-semibold text-text-muted">
                      By social media platform
                    </p>
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {Object.entries(byPlatformResults).map(([plat, tags]) => (
                        <div
                          key={plat}
                          className="rounded-lg border border-border bg-surface-muted/30 p-2.5"
                        >
                          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-text">
                            <PlatformIcon
                              platform={plat}
                              sx={{ fontSize: 14, color: getPlatformColor(plat) }}
                            />
                            <span>{getPlatformName(plat)}</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {tags.map((item) => {
                              const active = selectedDiscovered.includes(item.tag);
                              return (
                                <button
                                  key={`${plat}-${item.tag}`}
                                  type="button"
                                  onClick={() =>
                                    setSelectedDiscovered((prev) =>
                                      prev.includes(item.tag)
                                        ? prev.filter((t) => t !== item.tag)
                                        : [...prev, item.tag],
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                    active
                                      ? 'border-brand bg-brand/15 text-brand'
                                      : 'border-border bg-surface text-text hover:border-border-strong'
                                  }`}
                                >
                                  <span>#{item.tag}</span>
                                  {item.source === 'post' && item.count ? (
                                    <span className="text-[10px] text-text-subtle">
                                      ×{item.count}
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardBody>
            </Card>

            {/* Saved sets filter bar */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[220px] flex-1">
                <SearchIcon
                  fontSize="small"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-subtle"
                />
                <input
                  type="text"
                  value={setFilterQuery}
                  onChange={(e) => setSetFilterQuery(e.target.value)}
                  placeholder="Filter saved sets by name or #tag…"
                  className="h-9 w-full rounded-[10px] border border-border bg-surface pl-9 pr-3 text-sm text-text placeholder:text-text-subtle focus:border-brand focus:outline-none"
                />
              </div>
              {isAgency && (
                <select
                  aria-label="Filter hashtag sets by client"
                  value={setClientFilter}
                  onChange={(e) => setSetClientFilter(e.target.value)}
                  className="h-9 rounded-[10px] border border-border bg-surface px-3 text-sm font-medium text-text focus:border-brand focus:outline-none"
                >
                  <option value="all">All clients ({sets.length})</option>
                  <option value="agency">
                    Agency-wide ({sets.filter((s) => !s.clientId).length})
                  </option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({sets.filter((s) => s.clientId === c.id).length})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {filteredSets.length === 0 ? (
              <Card>
                <CardBody className="py-12 text-center">
                  <h2 className="mb-2 text-lg font-semibold text-text">
                    {sets.length === 0 ? 'No hashtag sets' : 'No matching hashtag sets'}
                  </h2>
                  <p className="mb-6 text-sm text-text-muted">
                    {sets.length === 0
                      ? 'Save the tags you use together and insert them with one click, spelled the same way every time.'
                      : 'Try clearing your filter or create a new set for this client.'}
                  </p>
                  {may('hashtags', 'write') && (
                    <Button
                      variant="primary"
                      icon={<AddIcon fontSize="small" />}
                      onClick={() => openNewSetDialog()}
                    >
                      New hashtag set
                    </Button>
                  )}
                </CardBody>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {filteredSets.map((set) => (
                  <Card key={set.id}>
                    <CardBody>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-lg font-semibold text-text">{set.name}</p>
                          {isAgency && (
                            <p className="mt-0.5 truncate text-xs text-text-muted">
                              {set.client ? `Client: ${set.client.name}` : 'Agency-wide'}
                            </p>
                          )}
                        </div>
                        <Badge>used {set.useCount}×</Badge>
                        <IconButton
                          label={`Copy ${set.name}`}
                          onClick={() => copyTags(set.hashtags, set.id)}
                        >
                          <CopyIcon fontSize="small" />
                        </IconButton>
                        {may('hashtags', 'update') && (
                          <IconButton
                            label={`Edit ${set.name}`}
                            onClick={() => openEditSetDialog(set)}
                          >
                            <EditIcon fontSize="small" />
                          </IconButton>
                        )}
                        {may('hashtags', 'delete') && (
                          <IconButton label={`Delete ${set.name}`} onClick={() => removeSet(set)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-1">
                        {set.hashtags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => copyTags([tag])}
                            className="rounded-full border border-border bg-surface-muted px-2 py-0.5 text-xs font-medium text-text hover:border-border-strong"
                            title="Click to copy tag"
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    </CardBody>
                  </Card>
                ))}
              </div>
            )}
          </div>
        ) : /* Music. The tab loaded its tracks but had no branch of its own, so it
              showed the hashtag sets instead. */
        tracks.length === 0 ? (
          <Card>
            <CardBody className="py-12 text-center">
              <h2 className="mb-2 text-lg font-semibold text-text">No music yet</h2>
              <p className="mb-6 text-sm text-text-muted">
                Add tracks you have the right to use, with their licence, and they become
                available behind generated videos.
              </p>
              {may('posts', 'write') && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    icon={<SearchIcon fontSize="small" />}
                    onClick={() => setStockMusicOpen(true)}
                  >
                    Search stock music
                  </Button>
                  <Button
                    variant="primary"
                    icon={<AddIcon fontSize="small" />}
                    onClick={() => setTrackDialog(true)}
                  >
                    Add music
                  </Button>
                </div>
              )}
            </CardBody>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {tracks.map((track) => (
              <Card key={track.id}>
                <CardBody>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-text">{track.title}</p>
                      <p className="truncate text-xs text-text-muted">
                        {track.artist || 'Unknown artist'}
                        {track.mood ? ` · ${track.mood}` : ''}
                      </p>
                    </div>
                    {may('posts', 'write') && (
                      <IconButton label={`Remove ${track.title}`} onClick={() => removeTrack(track)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1">
                    <Badge>{track.license}</Badge>
                    {track.isOwn && <Badge tone="success">yours</Badge>}
                  </div>
                  {track.attribution && (
                    <p className="mt-2 text-xs text-text-muted">{track.attribution}</p>
                  )}
                  {/* Playable here, so a track can be checked before it is used. */}
                  <audio controls src={track.url} className="mt-3 w-full" />
                </CardBody>
              </Card>
            ))}
          </div>
        )}

        {/* New / Edit hashtag set */}
        <Modal
          open={setDialog}
          onClose={() => {
            setSetDialog(false);
            setEditingSet(null);
          }}
          size="md"
          title={editingSet ? `Edit "${editingSet.name}"` : 'New hashtag set'}
          footer={
            <>
              <Button
                onClick={() => {
                  setSetDialog(false);
                  setEditingSet(null);
                }}
              >
                Cancel
              </Button>
              <Button variant="primary" onClick={saveSet} loading={saving} disabled={!setName.trim()}>
                {editingSet ? 'Save changes' : 'Save'}
              </Button>
            </>
          }
        >
          <Input
            label="Name"
            fieldClassName="mb-4"
            placeholder="Product launches"
            value={setName}
            onChange={(e) => setSetName(e.target.value)}
            autoFocus
          />
          {isAgency && (
            <div className="mb-4">
              <label
                htmlFor="hashtag-set-client"
                className="mb-1.5 block text-xs font-semibold text-text"
              >
                Client (optional)
              </label>
              <select
                id="hashtag-set-client"
                value={setClientId}
                onChange={(e) => setSetClientId(e.target.value)}
                className="h-10 w-full rounded-[10px] border border-border bg-surface px-3 text-sm text-text focus:border-brand focus:outline-none"
              >
                <option value="">Agency-wide (all clients)</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Textarea
            label="Hashtags"
            rows={3}
            placeholder="#marketing #socialmedia saas"
            value={setTags}
            onChange={(e) => setSetTags(e.target.value)}
            hint="Separated by spaces or commas. The # is optional and case does not matter — they are stored one way so they stay consistent."
          />
        </Modal>

        {/* Connect a feed */}
        <Modal
          open={feedDialog}
          onClose={() => setFeedDialog(false)}
          size="md"
          title="Connect a feed"
          footer={
            <>
              <Button onClick={() => setFeedDialog(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={saveFeed}
                loading={saving}
                disabled={!feedDraft.url.trim()}
              >
                Connect
              </Button>
            </>
          }
        >
          <Input
            label="Feed URL"
            fieldClassName="mb-4"
            placeholder="https://example.com/blog/feed"
            value={feedDraft.url}
            onChange={(e) => setFeedDraft({ ...feedDraft, url: e.target.value })}
            autoFocus
            hint="RSS or Atom. It is read once now, so a typo is caught here rather than silently importing nothing."
          />
          <Input
            label="Name"
            fieldClassName="mb-4"
            value={feedDraft.name}
            onChange={(e) => setFeedDraft({ ...feedDraft, name: e.target.value })}
          />
          <Input
            label="Post template"
            fieldClassName="mb-4"
            value={feedDraft.template}
            onChange={(e) => setFeedDraft({ ...feedDraft, template: e.target.value })}
            hint="Takes {title}, {link}, {description} and {author}."
          />
          <Select
            label="Where new items go"
            fieldClassName="mb-4"
            value={feedDraft.categoryId}
            onChange={(e) => setFeedDraft({ ...feedDraft, categoryId: e.target.value })}
            hint={
              feedDraft.categoryId
                ? 'Items join the queue and publish in that category’s slots.'
                : 'Items are saved as drafts for someone to look over.'
            }
          >
            <option value="">Save as drafts</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                Queue in {category.name}
              </option>
            ))}
          </Select>
          <Input
            type="number"
            label="Ignore items older than (days)"
            value={feedDraft.maxAgeDays}
            onChange={(e) => setFeedDraft({ ...feedDraft, maxAgeDays: Number(e.target.value) })}
            hint="Stops a newly connected feed importing its whole archive."
          />
        </Modal>

        {/* Add music. The upload handler existed with nothing to open it. */}
        <Modal
          open={trackDialog}
          onClose={() => setTrackDialog(false)}
          size="md"
          title="Add music"
          description="Only add what you have the right to use. The licence is asked for now, while the source page is still open."
          footer={
            <>
              <Button onClick={() => setTrackDialog(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={uploadTrack}
                loading={uploadingTrack}
                disabled={!trackFile || !trackDraft.title.trim() || !trackDraft.license.trim()}
              >
                Add track
              </Button>
            </>
          }
        >
          <label className="mb-4 flex w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-border px-3.5 py-4 text-sm text-text transition-colors hover:bg-surface-muted">
            <MusicIcon fontSize="small" />
            {trackFile ? trackFile.name : 'Choose an audio file'}
            <input
              type="file"
              hidden
              accept="audio/*"
              onChange={(event) => setTrackFile(event.target.files?.[0] ?? null)}
            />
          </label>

          <Input
            label="Title"
            required
            fieldClassName="mb-4"
            value={trackDraft.title}
            onChange={(e) => setTrackDraft({ ...trackDraft, title: e.target.value })}
          />
          <Input
            label="Artist"
            fieldClassName="mb-4"
            value={trackDraft.artist}
            onChange={(e) => setTrackDraft({ ...trackDraft, artist: e.target.value })}
          />
          <Input
            label="Mood"
            fieldClassName="mb-4"
            placeholder="upbeat, calm, cinematic"
            value={trackDraft.mood}
            onChange={(e) => setTrackDraft({ ...trackDraft, mood: e.target.value })}
          />
          <Input
            label="Licence"
            required
            fieldClassName="mb-4"
            placeholder="CC BY 4.0, purchased, own recording"
            value={trackDraft.license}
            onChange={(e) => setTrackDraft({ ...trackDraft, license: e.target.value })}
          />
          <Input
            label="Attribution"
            fieldClassName="mb-4"
            hint="Credit the licence requires, if any."
            value={trackDraft.attribution}
            onChange={(e) => setTrackDraft({ ...trackDraft, attribution: e.target.value })}
          />
          <Input
            label="Source URL"
            value={trackDraft.sourceUrl}
            onChange={(e) => setTrackDraft({ ...trackDraft, sourceUrl: e.target.value })}
          />
        </Modal>
        <TrackSearchDialog
          open={stockMusicOpen}
          onClose={() => setStockMusicOpen(false)}
          onChoose={() => {
            setStockMusicOpen(false);
            void load();
          }}
        />
      </div>
    </>
  );
}
