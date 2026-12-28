'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/services/api';
import {
  Alert,
  Button,
  Card,
  CardBody,
  EmptyState,
  Input,
  Loading,
  Modal,
  PageHeader,
  Select,
  Tabs,
  Textarea,
} from '@/components/ui';

type Modality = 'text' | 'image' | 'video';

interface AiStatus {
  configured: boolean;
  textModel: string | null;
  imageModel: string | null;
  videoAvailable: boolean;
  pricing: Record<Modality, number>;
}

interface AiProfile {
  brandVoice: string | null;
  audience: string | null;
  industry: string | null;
  websiteUrl: string | null;
  languages: string[];
  bannedWords: string[];
  emojiPolicy: string;
  defaultCta: string | null;
  extraContext: string | null;
  usePerformanceSignals: boolean;
  useCompetitorSignals: boolean;
}

interface AiGeneration {
  id: string;
  modality: Modality;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  prompt: string;
  /** Absent in the list — it is fetched when a generation is opened. */
  outputs?: string[];
  creditsSpent: number | string;
  totalTokens: number | null;
  costUsd?: number | string | null;
  model?: string | null;
  durationMs?: number | null;
  errorMessage: string | null;
  createdAt: string;
}

interface AiTemplate {
  id: string;
  name: string;
  description: string | null;
  visualStyle: string;
  composition: string | null;
  mood: string | null;
  paletteMode: string;
  palette: string[];
  subjectGuidance: string | null;
  negativePrompt: string | null;
  allowText: boolean;
  textGuidance: string | null;
  size: string;
  captionTemplate: string | null;
  hashtags: string[];
  ctaOverride: string | null;
  isDefault: boolean;
}

/** What the brand-discovery run read, and what it concluded. */
interface LearnedBrand {
  summary: string;
  profile: { brandVoice: string | null; audience: string | null; industry: string | null };
  branding: { logoUrl: string | null; primaryColor: string | null; accentColor: string | null };
  template: Partial<AiTemplate> & { name: string };
  readFrom: { website: string | null; postsRead: number; imagesRead: number };
}

const EMPTY_TEMPLATE: Omit<AiTemplate, 'id'> = {
  name: '',
  description: '',
  visualStyle: 'photographic',
  composition: '',
  mood: '',
  paletteMode: 'accent',
  palette: [],
  subjectGuidance: '',
  negativePrompt: '',
  allowText: false,
  textGuidance: '',
  size: '1024x1024',
  captionTemplate: '',
  hashtags: [],
  ctaOverride: '',
  isDefault: false,
};

interface AiImage {
  id: string;
  prompt: string;
  createdAt: string;
  creditsSpent: number | string;
  model?: string | null;
  costUsd?: number | string | null;
  urls: string[];
}

interface AiUsage {
  totals: { generations: number; credits: number; tokens: number };
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string | null;
  createdAt: string;
}

interface PendingAction {
  id: string;
  tool: string;
  summary: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'failed';
  errorMessage: string | null;
}

/** Turns a tool result into a short line, rather than showing raw JSON. */
function describeToolMessage(content: string | null): string {
  if (!content) return 'Looked something up.';
  try {
    const parsed = JSON.parse(content);
    if (parsed?.status === 'awaiting_confirmation') return 'Waiting for your decision…';
    if (parsed?.status === 'approved_and_done') {
      return parsed?.result?.note ? `Done — ${parsed.result.note}` : 'Done.';
    }
    if (parsed?.status === 'declined_by_user') return 'You declined this.';
    if (parsed?.status === 'done_automatically') {
      return parsed?.result?.note
        ? `Done automatically — ${parsed.result.note}`
        : 'Done automatically, without asking.';
    }
    if (Array.isArray(parsed)) return `Looked up ${parsed.length} item(s).`;
    if (parsed?.error) return `That lookup failed: ${parsed.error}`;
    return 'Checked your account details.';
  } catch {
    return 'Looked something up.';
  }
}

const EMPTY_PROFILE: AiProfile = {
  brandVoice: '',
  audience: '',
  industry: '',
  websiteUrl: '',
  languages: [],
  bannedWords: [],
  emojiPolicy: 'sparing',
  defaultCta: '',
  extraContext: '',
  usePerformanceSignals: true,
  useCompetitorSignals: false,
};

/** Comma-separated text to a trimmed list, and back. */
const toList = (value: string): string[] =>
  value.split(',').map((item) => item.trim()).filter(Boolean);

export default function AiStudioPage() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [profile, setProfile] = useState<AiProfile>(EMPTY_PROFILE);
  const [clients, setClients] = useState<{ id: string; name?: string; companyName?: string }[]>([]);
  const [selectedClientId, setSelectedClientId] = useState('');
  const [loadingClientProfile, setLoadingClientProfile] = useState(false);
  const [generations, setGenerations] = useState<AiGeneration[]>([]);
  const [images, setImages] = useState<AiImage[]>([]);
  const [templates, setTemplates] = useState<AiTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [editingTemplate, setEditingTemplate] = useState<
    (Partial<AiTemplate> & { id?: string }) | null
  >(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [learning, setLearning] = useState(false);
  const [learned, setLearned] = useState<LearnedBrand | null>(null);
  const [loadingImages, setLoadingImages] = useState(false);
  const [imagesLoaded, setImagesLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  /**
   * Generating and tuning the brand are different jobs: one is done many times
   * a day, the other a handful of times ever. Keeping them on one page meant
   * scrolling past a long form to reach the box you actually came for.
   */
  const [tab, setTab] = useState<
    'generate' | 'gallery' | 'templates' | 'brand' | 'assistant'
  >('assistant');

  /*
   * The gallery is fetched the first time it is opened rather than on mount:
   * it carries the images themselves, so it is much heavier than the rest of
   * the page and most visits never open it.
   */
  useEffect(() => {
    if (tab !== 'gallery' || imagesLoaded || loadingImages) return;
    setLoadingImages(true);
    api
      .getAiImages(48)
      .then((response: any) => setImages(response.data ?? []))
      .catch(() => setImages([]))
      .finally(() => {
        setLoadingImages(false);
        setImagesLoaded(true);
      });
  }, [tab, imagesLoaded, loadingImages]);

  // Assistant
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatActions, setChatActions] = useState<PendingAction[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [conversations, setConversations] = useState<
    { id: string; title: string | null; updatedAt?: string }[]
  >([]);
  /** The rail is permanent on a desktop; on a phone it opens over the thread. */
  const [chatListOpen, setChatListOpen] = useState(false);
  /** Keeps the newest message in view without yanking the page around. */
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [modality, setModality] = useState<Modality>('text');
  const [prompt, setPrompt] = useState('');
  const [platform, setPlatform] = useState('');
  const [variants, setVariants] = useState(1);
  const [size, setSize] = useState('1024x1024');

  const [generating, setGenerating] = useState(false);
  /** The generation being looked at, fetched in full so its outputs are present. */
  const [openGeneration, setOpenGeneration] = useState<AiGeneration | null>(null);
  const [openingGeneration, setOpeningGeneration] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [outputs, setOutputs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  /**
   * `silent` refreshes the numbers without tearing the page down.
   *
   * Approving something called this, which flipped the page-wide loading flag
   * and replaced the conversation with a spinner — so acting on a proposal
   * looked like the studio restarting.
   */
  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      // Settled rather than all: usage or history failing should not take the
      // generator down with it, which is what turned one bad query into a page
      // that showed nothing at all.
      const [statusResult, profileResult, usageResult, historyResult, templatesResult, clientsResult] =
        await Promise.allSettled([
          api.getAiStatus(),
          api.getAiProfile(),
          api.getAiUsage(30),
          api.getAiGenerations(10),
          api.getAiTemplates(),
          api.getClients(),
        ]);

      if (statusResult.status === 'fulfilled') setStatus(statusResult.value.data ?? null);
      if (profileResult.status === 'fulfilled') {
        setProfile({ ...EMPTY_PROFILE, ...(profileResult.value.data ?? {}) });
      }
      if (usageResult.status === 'fulfilled') setUsage(usageResult.value.data ?? null);
      if (historyResult.status === 'fulfilled') setGenerations(historyResult.value.data ?? []);
      if (templatesResult.status === 'fulfilled') setTemplates(templatesResult.value.data ?? []);
      if (clientsResult.status === 'fulfilled') {
        const list = clientsResult.value.data?.data ?? clientsResult.value.data ?? [];
        setClients(Array.isArray(list) ? list : []);
      }

      const failed = [
        statusResult,
        profileResult,
        usageResult,
        historyResult,
        templatesResult,
      ].filter((result) => result.status === 'rejected');
      if (failed.length === 5) {
        setError('Could not load AI Studio.');
      } else if (failed.length > 0) {
        setError('Some of this page could not be loaded. What is shown is still accurate.');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load AI Studio.');
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Only when the assistant is on screen: no reason to fetch otherwise.
  useEffect(() => {
    if (tab !== 'assistant') return;
    api
      .getAiConversations()
      .then((response) => setConversations(response.data ?? []))
      .catch(() => setConversations([]));
  }, [tab, conversationId]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [chatMessages, chatBusy]);

  const cost = (status?.pricing?.[modality] ?? 0) * Math.max(1, variants);

  /**
   * Follow a submission to a conclusion.
   *
   * Polls rather than holding a request open, which is the point of moving
   * generation into the background. Gives up after five minutes so a job lost
   * on the server cannot spin here for ever — the history below still shows it.
   */
  const pollUntilDone = async (id: string): Promise<AiGeneration> => {
    const deadline = Date.now() + 5 * 60 * 1000;

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));

      const response = await api.getAiGeneration(id);
      const record: AiGeneration = response.data;

      if (record.status === 'succeeded' || record.status === 'failed') return record;
      setProgress(record.status === 'running' ? 'Generating…' : 'Queued…');
    }

    return {
      id,
      modality,
      status: 'failed',
      prompt: '',
      outputs: [],
      creditsSpent: 0,
      totalTokens: null,
      errorMessage: 'Still running after five minutes. It may yet finish — check the history below.',
      createdAt: new Date().toISOString(),
    };
  };

  /**
   * Ask the server to read the website and the published posts.
   *
   * What comes back fills only the fields that are still empty: someone who
   * has written their own brand voice should not have it quietly replaced by
   * an inferred one. The summary and the suggested template are shown so they
   * can be taken or ignored.
   */
  const handleClientChange = async (clientId: string) => {
    setSelectedClientId(clientId);
    setLearned(null);
    setError(null);
    setSuccess(null);
    setLoadingClientProfile(true);
    try {
      const response = await api.getAiProfile(clientId || undefined);
      setProfile({ ...EMPTY_PROFILE, ...(response.data ?? {}) });
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load brand parameters for this client.');
    } finally {
      setLoadingClientProfile(false);
    }
  };

  const handleLearn = async () => {
    setLearning(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await api.learnAiBrand({
        clientId: selectedClientId || undefined,
        websiteUrl: profile.websiteUrl || undefined,
      });
      const result: LearnedBrand = response.data;
      setLearned(result);
      setProfile((current) => ({
        ...current,
        brandVoice: current.brandVoice || result.profile.brandVoice || '',
        audience: current.audience || result.profile.audience || '',
        industry: current.industry || result.profile.industry || '',
      }));
      setSuccess(
        'Read your brand. Check what it filled in below, then save — the logo and colours it found are already stored.',
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not read your brand.');
    } finally {
      setLearning(false);
    }
  };

  const refreshTemplates = async () => {
    try {
      const response = await api.getAiTemplates();
      setTemplates(response.data ?? []);
    } catch {
      /* The list is not worth an error banner of its own. */
    }
  };

  const handleSaveTemplate = async () => {
    if (!editingTemplate?.name?.trim()) {
      setError('Give the template a name.');
      return;
    }
    setSavingTemplate(true);
    setError(null);
    try {
      const { id, ...body } = editingTemplate;
      if (id) {
        await api.updateAiTemplate(id, body);
      } else {
        await api.createAiTemplate(body);
      }
      await refreshTemplates();
      setEditingTemplate(null);
      setSuccess('Template saved. It shapes every image generated against it.');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save the template.');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      await api.deleteAiTemplate(id);
      await refreshTemplates();
      if (templateId === id) setTemplateId('');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not delete the template.');
    }
  };

  const handleGenerate = async () => {
    if (!prompt.trim()) {
      setError('Describe what you want before generating.');
      return;
    }
    setGenerating(true);
    setError(null);
    setSuccess(null);
    setOutputs([]);
    setProgress('Submitting…');
    try {
      // Generation runs in the background now: this returns a queued row, and
      // the work is followed by polling the id it hands back.
      const response = await api.generateAiContent({
        modality,
        prompt: prompt.trim(),
        variants,
        platform: platform || undefined,
        size: modality === 'image' ? size : undefined,
        templateId: templateId || undefined,
        clientId: selectedClientId || undefined,
      });

      const id: string | undefined = response.data?.id;
      if (!id) throw new Error('The server did not return a generation to follow.');

      setProgress('Queued…');
      const finished = await pollUntilDone(id);

      if (finished.status === 'succeeded') {
        setOutputs(finished.outputs ?? []);
        setSuccess(
          `Generated for ${finished.creditsSpent ?? cost} AI credits` +
            (finished.totalTokens ? ` · ${finished.totalTokens} tokens` : ''),
        );
      } else {
        setError(finished.errorMessage || 'That generation did not work.');
      }

      // Balances and history both moved, so re-read rather than guess. The
      // sidebar's AI credit meter listens for this.
      window.dispatchEvent(new Event('ai-credits-updated'));
      await load({ silent: true });
    } catch (err: any) {
      setError(err.response?.data?.message || 'That generation did not work.');
    } finally {
      setGenerating(false);
      setProgress(null);
    }
  };

  /** Messages worth rendering: everything except empty assistant turns. */
  const visibleChat = chatMessages.filter(
    (message) => message.content && message.content.trim().length > 0,
  );

  const pendingChatActions = chatActions.filter((action) => action.status === 'pending');

  /**
   * Decided actions stay on screen. Removing the card the moment it is approved
   * makes approving look exactly like doing nothing, which is what happened.
   */
  const decidedChatActions = chatActions.filter((action) => action.status !== 'pending');

  const startNewChat = () => {
    setConversationId(null);
    setChatMessages([]);
    setChatActions([]);
    setChatInput('');
  };

  const openConversation = async (id: string) => {
    if (!id) return startNewChat();
    setChatBusy(true);
    try {
      const response = await api.getAiConversation(id);
      setConversationId(id);
      setChatMessages(response.data?.messages ?? []);
      setChatActions(response.data?.actions ?? []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not open that conversation.');
    } finally {
      setChatBusy(false);
    }
  };

  const sendChat = async () => {
    const text = chatInput.trim();
    if (!text) return;

    setChatBusy(true);
    setError(null);
    // Shown immediately so the conversation does not appear to swallow it.
    setChatMessages((rows) => [
      ...rows,
      { id: `local-${Date.now()}`, role: 'user', content: text, createdAt: new Date().toISOString() },
    ]);
    setChatInput('');

    try {
      const response = await api.sendAiChatMessage({
        conversationId: conversationId ?? undefined,
        message: text,
      });
      setConversationId(response.data?.conversation?.id ?? null);
      setChatMessages(response.data?.messages ?? []);
      setChatActions(response.data?.actions ?? []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'The assistant could not answer.');
    } finally {
      setChatBusy(false);
    }
  };

  const decideAction = async (id: string, decision: 'confirm' | 'always' | 'reject') => {
    setChatBusy(true);
    setError(null);
    try {
      if (decision === 'always') {
        await api.alwaysAllowAiAction(id);
        setSuccess('Done — and I will not ask about that kind of action again.');
      } else if (decision === 'confirm') {
        await api.confirmAiAction(id);
        setSuccess('Done.');
      } else {
        await api.rejectAiAction(id);
      }
      await load({ silent: true });
    } catch (err: any) {
      setError(err.response?.data?.message || 'That action could not be completed.');
    } finally {
      // Refreshed whatever happened. This used to sit inside the try, after the
      // call, so a failed action left its card on screen still looking like a
      // decision waiting to be made — and clicking it again only produced
      // "that action was already failed".
      if (conversationId) {
        try {
          const refreshed = await api.getAiConversation(conversationId);
          setChatMessages(refreshed.data?.messages ?? []);
          setChatActions(refreshed.data?.actions ?? []);
        } catch {
          // The decision already happened; a stale panel is not worth an error.
        }
      }
      setChatBusy(false);
    }
  };

  const handleSaveProfile = async () => {
    setSavingProfile(true);
    setError(null);
    try {
      // Only the fields the API accepts. The profile we loaded also carries id,
      // organizationId and timestamps, and the server rejects properties it did
      // not ask for — sending the object back as-is fails validation outright.
      await api.updateAiProfile(
        {
          brandVoice: profile.brandVoice ?? '',
          audience: profile.audience ?? '',
          industry: profile.industry ?? '',
          websiteUrl: profile.websiteUrl ?? '',
          languages: profile.languages ?? [],
          bannedWords: profile.bannedWords ?? [],
          emojiPolicy: profile.emojiPolicy,
          defaultCta: profile.defaultCta ?? '',
          extraContext: profile.extraContext ?? '',
          usePerformanceSignals: profile.usePerformanceSignals,
          useCompetitorSignals: profile.useCompetitorSignals,
        },
        selectedClientId || undefined,
      );
      setSuccess('Brand parameters saved. They apply to every generation from now on.');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save those parameters.');
    } finally {
      setSavingProfile(false);
    }
  };

  const openGenerationDetail = async (id: string) => {
    setOpeningGeneration(true);
    setError(null);
    try {
      const response = await api.getAiGeneration(id);
      setOpenGeneration(response.data ?? null);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not open that generation.');
    } finally {
      setOpeningGeneration(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setSuccess('Copied.');
    } catch {
      setError('Your browser would not let us copy that.');
    }
  };

  return (
    <>
      <div className="w-full">
        <PageHeader
          title="AI Studio"
          description="Generate captions and images from your brand's own voice. Generation uses the AI provider configured on your server."
          className="mb-6"
        />

        {error && (
          <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
            {error}
          </Alert>
        )}
        {success && (
          <Alert tone="success" onClose={() => setSuccess(null)} className="mb-4">
            {success}
          </Alert>
        )}

        {loading ? (
          <Loading label="Loading AI Studio…" />
        ) : (
          <div className="flex flex-col gap-6">
            {status && !status.configured && (
              <Alert tone="warning">
                No AI provider is configured yet, so generation is unavailable. A platform
                administrator can set OPENAI_API_KEY or GEMINI_API_KEY in the backend .env and restart.
              </Alert>
            )}

            <Tabs
              items={[
                { id: 'assistant', label: 'Assistant' },
                { id: 'gallery', label: 'Images' },
                { id: 'templates', label: 'Templates' },
                { id: 'brand', label: 'Brand parameters' },
              ]}
              value={tab}
              onChange={(id) =>
                setTab(id as 'generate' | 'gallery' | 'templates' | 'brand' | 'assistant')
              }
            />

            {tab === 'generate' && (
              <>
            {/* Usage. Two across on a phone, four on a desktop. */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                { label: 'Generations (30d)', value: usage?.totals.generations ?? 0 },
                { label: 'AI credits spent', value: usage?.totals.credits ?? 0 },
                { label: 'Tokens used', value: (usage?.totals.tokens ?? 0).toLocaleString() },
                { label: 'Cost of this run', value: `${cost} credit${cost === 1 ? '' : 's'}` },
              ].map((tile) => (
                <Card key={tile.label}>
                  <CardBody>
                    <div className="text-xs text-text-muted">{tile.label}</div>
                    <div className="mt-1 text-xl font-semibold text-text">{tile.value}</div>
                  </CardBody>
                </Card>
              ))}
            </div>

            <Card>
              <CardBody>
                <h2 className="mb-4 text-lg font-semibold text-text">Generate</h2>

                {clients.length > 0 && (
                  <div className="mb-4 md:max-w-sm">
                    <Select
                      label="Client brand"
                      hint="Applies this client's brand parameters to the generation."
                      value={selectedClientId}
                      onChange={(event) => handleClientChange(event.target.value)}
                    >
                      <option value="">Agency default</option>
                      {clients.map((client) => (
                        <option key={client.id} value={client.id}>
                          {client.companyName || client.name || 'Unnamed client'}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}

                <div className="grid gap-4 md:grid-cols-3">
                  <Select
                    label="What to make"
                    value={modality}
                    onChange={(event) => setModality(event.target.value as Modality)}
                  >
                    <option value="text">Caption or post text</option>
                    <option value="image">Image</option>
                    <option value="video">Video (not available yet)</option>
                  </Select>

                  <Select
                    label="For which platform"
                    hint="Shapes length and tone."
                    value={platform}
                    onChange={(event) => setPlatform(event.target.value)}
                  >
                    <option value="">Any</option>
                    <option value="all">All platforms — one version each</option>
                    <option value="instagram">Instagram</option>
                    <option value="facebook">Facebook</option>
                    <option value="tiktok">TikTok</option>
                    <option value="linkedin">LinkedIn</option>
                    <option value="twitter">X / Twitter</option>
                    <option value="youtube">YouTube</option>
                  </Select>

                  <Select
                    label="Variants"
                    hint="Each one is charged."
                    value={String(variants)}
                    onChange={(event) => setVariants(Number(event.target.value))}
                  >
                    {[1, 2, 3, 4].map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </Select>
                </div>

                {templates.length > 0 && (
                  <div className="mt-4 md:max-w-sm">
                    <Select
                      label="Template"
                      hint="The visual recipe this is generated against."
                      value={templateId}
                      onChange={(event) => setTemplateId(event.target.value)}
                    >
                      <option value="">
                        {templates.some((template) => template.isDefault)
                          ? 'Default template'
                          : 'No template'}
                      </option>
                      {templates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                          {template.isDefault ? ' (default)' : ''}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}

                {modality === 'image' && (
                  <div className="mt-4 md:max-w-xs">
                    <Input
                      label="Image size"
                      value={size}
                      onChange={(event) => setSize(event.target.value)}
                    />
                  </div>
                )}

                <div className="mt-4">
                  <Textarea
                    label="What should it say?"
                    hint="Describe the post. Your brand parameters below are applied automatically."
                    rows={4}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                  />
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button
                    variant="primary"
                    disabled={generating || !status?.configured || modality === 'video'}
                    onClick={handleGenerate}
                  >
                    {generating
                      ? progress ?? 'Generating…'
                      : `Generate · ${cost} credit${cost === 1 ? '' : 's'}`}
                  </Button>
                  {modality === 'video' && (
                    <span className="text-xs text-text-muted">
                      Video generation is not wired up yet.
                    </span>
                  )}
                </div>

                {outputs.length > 0 && (
                  <div className="mt-6 flex flex-col gap-3">
                    {outputs.map((output, index) => (
                      <div key={index} className="rounded-md border border-border p-3">
                        {modality === 'image' ? (
                          <img
                            src={output}
                            alt={`Generated ${index + 1}`}
                            className="max-w-full rounded"
                          />
                        ) : (
                          <>
                            <p className="whitespace-pre-wrap text-sm text-text">{output}</p>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="mt-3"
                              onClick={() => copy(output)}
                            >
                              Copy
                            </Button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
              </>
            )}

            {tab === 'brand' && (
            <Card>
              <CardBody>
                <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="mb-1 text-lg font-semibold text-text">Brand parameters</h2>
                    <p className="text-sm text-text-muted">
                      Set once, applied to everything generated. This is what stops the output
                      sounding like anyone else&apos;s.
                    </p>
                  </div>
                  {clients.length > 0 && (
                    <div className="w-full sm:w-64">
                      <Select
                        label="Client"
                        value={selectedClientId}
                        disabled={loadingClientProfile}
                        onChange={(event) => handleClientChange(event.target.value)}
                      >
                        <option value="">Agency default</option>
                        {clients.map((client) => (
                          <option key={client.id} value={client.id}>
                            {client.companyName || client.name || 'Unnamed client'}
                          </option>
                        ))}
                      </Select>
                    </div>
                  )}
                </div>

                <div className="mb-6 rounded-lg border border-border bg-surface-sunken p-4">
                  <h3 className="text-sm font-semibold text-text">
                    Work this out from our own material
                  </h3>
                  <p className="mt-1 text-xs text-text-muted">
                    Reads the website in the field below and your published posts, then fills
                    in what it can. The logo and colours it finds are saved straight away;
                    everything else is a suggestion you can edit before saving.
                  </p>
                  <Button
                    className="mt-3"
                    variant="secondary"
                    disabled={learning || !status?.configured}
                    onClick={handleLearn}
                  >
                    {learning ? 'Reading…' : 'Read my website and posts'}
                  </Button>

                  {learned && (
                    <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
                      <p className="text-sm text-text">{learned.summary}</p>
                      <p className="text-xs text-text-muted">
                        Read {learned.readFrom.postsRead} post
                        {learned.readFrom.postsRead === 1 ? '' : 's'} and{' '}
                        {learned.readFrom.imagesRead} image
                        {learned.readFrom.imagesRead === 1 ? '' : 's'}
                        {learned.readFrom.website ? ` plus ${learned.readFrom.website}` : ''}.
                      </p>

                      <div className="flex flex-wrap items-center gap-3">
                        {learned.branding.logoUrl && (
                          <img
                            src={learned.branding.logoUrl}
                            alt="Brand logo"
                            className="h-10 w-auto rounded border border-border bg-white p-1"
                          />
                        )}
                        {[learned.branding.primaryColor, learned.branding.accentColor]
                          .filter(Boolean)
                          .map((colour) => (
                            <span key={colour} className="flex items-center gap-1.5">
                              <span
                                className="h-5 w-5 rounded border border-border"
                                style={{ backgroundColor: colour as string }}
                              />
                              <span className="font-mono text-xs text-text-muted">{colour}</span>
                            </span>
                          ))}
                      </div>

                      <div>
                        <Button
                          variant="secondary"
                          onClick={() => {
                            setEditingTemplate({ ...EMPTY_TEMPLATE, ...learned.template });
                            setTab('templates');
                          }}
                        >
                          Make a template from this
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <Textarea
                    label="Voice"
                    hint="How the brand sounds."
                    rows={3}
                    value={profile.brandVoice ?? ''}
                    onChange={(event) => setProfile({ ...profile, brandVoice: event.target.value })}
                  />
                  <Textarea
                    label="Audience"
                    hint="Who is being written for."
                    rows={3}
                    value={profile.audience ?? ''}
                    onChange={(event) => setProfile({ ...profile, audience: event.target.value })}
                  />
                  <Input
                    label="Industry"
                    value={profile.industry ?? ''}
                    onChange={(event) => setProfile({ ...profile, industry: event.target.value })}
                  />
                  <Input
                    label="Website"
                    value={profile.websiteUrl ?? ''}
                    onChange={(event) => setProfile({ ...profile, websiteUrl: event.target.value })}
                  />
                  <Input
                    label="Languages"
                    hint="Comma separated, e.g. en, ne"
                    value={(profile.languages ?? []).join(', ')}
                    onChange={(event) =>
                      setProfile({ ...profile, languages: toList(event.target.value) })
                    }
                  />
                  <Input
                    label="Never say"
                    hint="Words or claims to avoid, comma separated."
                    value={(profile.bannedWords ?? []).join(', ')}
                    onChange={(event) =>
                      setProfile({ ...profile, bannedWords: toList(event.target.value) })
                    }
                  />
                  <Select
                    label="Emoji"
                    value={profile.emojiPolicy}
                    onChange={(event) => setProfile({ ...profile, emojiPolicy: event.target.value })}
                  >
                    <option value="none">None</option>
                    <option value="sparing">Sparing</option>
                    <option value="liberal">Liberal</option>
                  </Select>
                  <Input
                    label="Usual call to action"
                    value={profile.defaultCta ?? ''}
                    onChange={(event) => setProfile({ ...profile, defaultCta: event.target.value })}
                  />
                </div>

                <div className="mt-4">
                  <Textarea
                    label="Anything else"
                    hint="Context the fields above do not cover."
                    rows={3}
                    value={profile.extraContext ?? ''}
                    onChange={(event) =>
                      setProfile({ ...profile, extraContext: event.target.value })
                    }
                  />
                </div>

                <div className="mt-4 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-text">
                    <input
                      type="checkbox"
                      checked={profile.usePerformanceSignals}
                      onChange={(event) =>
                        setProfile({ ...profile, usePerformanceSignals: event.target.checked })
                      }
                    />
                    Learn from my best-performing posts
                  </label>
                  <label className="flex items-center gap-2 text-sm text-text">
                    <input
                      type="checkbox"
                      checked={profile.useCompetitorSignals}
                      onChange={(event) =>
                        setProfile({ ...profile, useCompetitorSignals: event.target.checked })
                      }
                    />
                    Also learn from tracked competitors
                  </label>
                  <p className="text-xs text-text-muted">
                    Competitor posts are sent to the AI provider when this is on.
                  </p>
                </div>

                <Button
                  variant="primary"
                  className="mt-4"
                  disabled={savingProfile}
                  onClick={handleSaveProfile}
                >
                  {savingProfile ? 'Saving…' : 'Save parameters'}
                </Button>
              </CardBody>
            </Card>
            )}

            {tab === 'assistant' && (
            <div className="relative flex h-[72vh] min-h-[520px] overflow-hidden rounded-xl border border-border bg-surface">
              {/*
                The conversation rail. A dropdown made every past chat invisible
                until you went looking for it, which is the wrong shape for
                something you switch between constantly. It is a permanent
                column on a desktop and a drawer over the thread on a phone.
              */}
              <aside
                className={`${
                  chatListOpen ? 'absolute inset-y-0 left-0 z-20 flex w-72 shadow-xl' : 'hidden'
                } flex-col border-r border-border bg-surface-sunken md:relative md:z-auto md:flex md:w-64 md:shadow-none`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
                  <span className="text-sm font-semibold text-text">Chats</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      startNewChat();
                      setChatListOpen(false);
                    }}
                  >
                    New
                  </Button>
                </div>

                <div className="flex-1 overflow-y-auto p-2">
                  {conversations.length === 0 ? (
                    <p className="p-2 text-xs text-text-muted">
                      Nothing yet. Ask something to start a chat.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {conversations.map((conversation) => (
                        <button
                          key={conversation.id}
                          type="button"
                          onClick={() => {
                            openConversation(conversation.id);
                            setChatListOpen(false);
                          }}
                          className={`w-full rounded-md px-2.5 py-2 text-left transition-colors ${
                            conversation.id === conversationId
                              ? 'bg-primary/10 text-text'
                              : 'text-text-muted hover:bg-surface hover:text-text'
                          }`}
                        >
                          <span className="block truncate text-sm">
                            {conversation.title || 'Untitled'}
                          </span>
                          {conversation.updatedAt && (
                            <span className="mt-0.5 block text-[11px] text-text-muted">
                              {new Date(conversation.updatedAt).toLocaleDateString()}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </aside>

              {chatListOpen && (
                <button
                  type="button"
                  aria-label="Close chat list"
                  className="absolute inset-0 z-10 bg-black/40 md:hidden"
                  onClick={() => setChatListOpen(false)}
                />
              )}

              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    className="md:hidden"
                    onClick={() => setChatListOpen(true)}
                  >
                    Chats
                  </Button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-text">
                      {conversations.find((conversation) => conversation.id === conversationId)
                        ?.title || 'New chat'}
                    </p>
                    <p className="truncate text-xs text-text-muted">
                      Nothing touches your account until you approve it.
                    </p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={startNewChat}>
                    New chat
                  </Button>
                </div>

                {/* The thread itself takes whatever height is left over. */}
                <div
                  ref={scrollRef}
                  className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
                >
                  {visibleChat.length === 0 && !chatBusy ? (
                    <div className="m-auto max-w-sm text-center">
                      <p className="text-sm font-medium text-text">Ask for anything</p>
                      <p className="mt-1 text-sm text-text-muted">
                        &ldquo;Draft a Mangsir booking post and schedule it for tomorrow
                        morning&rdquo; · &ldquo;Make a category for venue spotlights&rdquo;
                      </p>
                    </div>
                  ) : (
                    visibleChat.map((message) =>
                      message.role === 'tool' ? (
                        // Shown, but quietly: this is the assistant looking things up,
                        // not part of the conversation.
                        <p key={message.id} className="px-1 text-xs italic text-text-muted">
                          {describeToolMessage(message.content)}
                        </p>
                      ) : (
                        <div
                          key={message.id}
                          className={
                            message.role === 'user'
                              ? 'max-w-[85%] self-end rounded-2xl rounded-br-sm bg-primary/10 px-3 py-2'
                              : 'max-w-[85%] self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3 py-2'
                          }
                        >
                          <p className="whitespace-pre-wrap text-sm text-text">{message.content}</p>
                          <p className="mt-1 text-[11px] text-text-muted">
                            {new Date(message.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </p>
                        </div>
                      ),
                    )
                  )}

                  {chatBusy && (
                    <div className="max-w-[85%] self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3 py-2">
                      <span className="inline-flex gap-1" aria-label="Thinking">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-muted" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-muted [animation-delay:150ms]" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-muted [animation-delay:300ms]" />
                      </span>
                    </div>
                  )}
                </div>

                <div className="border-t border-border px-4 pb-4">
                {decidedChatActions.length > 0 && (
                  <div className="mt-3 flex flex-col gap-1.5">
                    {decidedChatActions.map((action) => (
                      <p key={action.id} className="px-1 text-xs text-text-muted">
                        {action.status === 'confirmed'
                          ? `✓ ${action.summary}`
                          : action.status === 'rejected'
                            ? `Declined: ${action.summary}`
                            : `✕ Could not do it — ${action.errorMessage || action.summary}`}
                      </p>
                    ))}
                  </div>
                )}

                {pendingChatActions.length > 0 && (
                  <div className="mt-3 flex flex-col gap-2">
                    {pendingChatActions.map((action) => (
                      <div
                        key={action.id}
                        className="rounded-md border border-warning/40 bg-warning/5 p-3"
                      >
                        <p className="text-xs font-medium uppercase tracking-wide text-text-muted">
                          Needs your approval
                        </p>
                        <p className="mt-1 text-sm text-text">{action.summary}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={chatBusy}
                            onClick={() => decideAction(action.id, 'confirm')}
                          >
                            Do it
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={chatBusy}
                            onClick={() => decideAction(action.id, 'always')}
                          >
                            Always allow this
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={chatBusy}
                            onClick={() => decideAction(action.id, 'reject')}
                          >
                            Not now
                          </Button>
                        </div>
                        <p className="mt-2 text-[11px] text-text-muted">
                          &ldquo;Always allow&rdquo; covers this kind of action only, and can be
                          undone in your brand parameters.
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Composer. Enter sends, shift+enter starts a new line. */}
                <div className="mt-3 flex items-end gap-2">
                  <div className="flex-1">
                    <Textarea
                      label=""
                      rows={2}
                      placeholder="Ask for a draft, a category, or a scheduled post…"
                      value={chatInput}
                      disabled={chatBusy}
                      onChange={(event) => setChatInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          sendChat();
                        }
                      }}
                    />
                  </div>
                  <Button
                    variant="primary"
                    disabled={chatBusy || !chatInput.trim()}
                    onClick={sendChat}
                  >
                    Send
                  </Button>
                </div>
                </div>
              </div>
            </div>
            )}

            {tab === 'templates' && (
              <Card>
                <CardBody>
                  <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-text">Post templates</h2>
                      <p className="mt-1 text-sm text-text-muted">
                        The brand profile says how your posts sound. A template says how they
                        look — so a run of posts reads as one brand instead of a series of
                        stock photos.
                      </p>
                    </div>
                    <Button
                      variant="primary"
                      onClick={() => setEditingTemplate({ ...EMPTY_TEMPLATE })}
                    >
                      New template
                    </Button>
                  </div>

                  {templates.length === 0 ? (
                    <EmptyState
                      title="No templates yet"
                      description="Make one, or let the Brand tab read your website and posts and suggest one."
                    />
                  ) : (
                    <div className="flex flex-col divide-y divide-border">
                      {templates.map((template) => (
                        <div
                          key={template.id}
                          className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                        >
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-text">
                              {template.name}
                              {template.isDefault && (
                                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-normal text-primary">
                                  Default
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 text-xs text-text-muted">
                              {template.visualStyle}
                              {template.mood ? ` · ${template.mood}` : ''}
                              {template.allowText ? ' · text allowed' : ''}
                            </p>
                            {template.description && (
                              <p className="mt-1 text-xs text-text-muted">{template.description}</p>
                            )}
                            {template.palette.length > 0 && (
                              <div className="mt-2 flex gap-1">
                                {template.palette.map((colour) => (
                                  <span
                                    key={colour}
                                    title={colour}
                                    className="h-4 w-4 rounded border border-border"
                                    style={{ backgroundColor: colour }}
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 gap-2">
                            <Button
                              variant="secondary"
                              onClick={() => setEditingTemplate({ ...template })}
                            >
                              Edit
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => handleDeleteTemplate(template.id)}
                            >
                              Delete
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardBody>
              </Card>
            )}

            {tab === 'gallery' && (
              <Card>
                <CardBody>
                  <h2 className="mb-1 text-lg font-semibold text-text">Generated images</h2>
                  <p className="mb-4 text-sm text-text-muted">
                    Every image this organisation has generated. Select one to see it full size
                    and what it cost.
                  </p>

                  {loadingImages ? (
                    <Loading label="Loading images…" />
                  ) : images.length === 0 ? (
                    <EmptyState
                      title="No images yet"
                      description="Images you generate — on the Generate tab or through the assistant — collect here."
                    />
                  ) : (
                    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
                      {images.flatMap((image) =>
                        image.urls.map((url, index) => (
                          <button
                            key={`${image.id}-${index}`}
                            type="button"
                            onClick={() => openGenerationDetail(image.id)}
                            className="group flex flex-col overflow-hidden rounded-lg border border-border text-left transition-shadow hover:shadow-md"
                          >
                            <img
                              src={url}
                              alt={image.prompt}
                              loading="lazy"
                              className="aspect-square w-full bg-surface-sunken object-cover"
                            />
                            <span className="flex flex-col gap-1 p-2">
                              <span className="line-clamp-2 text-xs text-text">{image.prompt}</span>
                              <span className="text-[11px] text-text-muted">
                                {new Date(image.createdAt).toLocaleDateString()} ·{' '}
                                {Number(image.creditsSpent)} credits
                              </span>
                            </span>
                          </button>
                        )),
                      )}
                    </div>
                  )}
                </CardBody>
              </Card>
            )}

            {tab === 'generate' && (
            <Card>
              <CardBody>
                <h2 className="mb-4 text-lg font-semibold text-text">Recent generations</h2>
                {generations.length === 0 ? (
                  <EmptyState
                    title="Nothing generated yet"
                    description="What you generate appears here, with what it cost."
                  />
                ) : (
                  <div className="flex flex-col divide-y divide-border">
                    {generations.map((generation) => (
                      <button
                        key={generation.id}
                        type="button"
                        onClick={() => openGenerationDetail(generation.id)}
                        className="flex w-full flex-col gap-1 rounded-md py-3 text-left transition-colors hover:bg-surface-sunken sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm text-text">{generation.prompt}</p>
                          <p className="text-xs text-text-muted">
                            {new Date(generation.createdAt).toLocaleString()} · {generation.modality}
                            {generation.status === 'failed' &&
                              ` · failed: ${generation.errorMessage ?? 'unknown error'}`}
                          </p>
                        </div>
                        <div className="shrink-0 text-xs text-text-muted sm:text-right">
                          {Number(generation.creditsSpent)} credits
                          {generation.totalTokens ? ` · ${generation.totalTokens} tokens` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
            )}
          </div>
        )}

        <Modal
          open={Boolean(editingTemplate)}
          onClose={() => setEditingTemplate(null)}
          size="lg"
          title={editingTemplate?.id ? 'Edit template' : 'New template'}
          description="Everything here is optional except the name. What you leave blank simply is not sent to the image model."
        >
          {editingTemplate && (
            <div className="flex flex-col gap-4">
              <div className="grid gap-4 md:grid-cols-2">
                <Input
                  label="Name"
                  value={editingTemplate.name ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, name: event.target.value })
                  }
                />
                <Select
                  label="Visual style"
                  value={editingTemplate.visualStyle ?? 'photographic'}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, visualStyle: event.target.value })
                  }
                >
                  <option value="photographic">Photographic</option>
                  <option value="illustration">Illustration</option>
                  <option value="flat-graphic">Flat graphic</option>
                  <option value="3d-render">3D render</option>
                  <option value="minimal">Minimal</option>
                  <option value="collage">Collage</option>
                </Select>
              </div>

              <Textarea
                label="When to use it"
                rows={2}
                value={editingTemplate.description ?? ''}
                onChange={(event) =>
                  setEditingTemplate({ ...editingTemplate, description: event.target.value })
                }
              />

              <div className="grid gap-4 md:grid-cols-2">
                <Textarea
                  label="Composition"
                  hint="How the frame is arranged."
                  rows={2}
                  value={editingTemplate.composition ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, composition: event.target.value })
                  }
                />
                <Textarea
                  label="Mood and light"
                  rows={2}
                  value={editingTemplate.mood ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, mood: event.target.value })
                  }
                />
                <Textarea
                  label="Usually in frame"
                  rows={2}
                  value={editingTemplate.subjectGuidance ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, subjectGuidance: event.target.value })
                  }
                />
                <Textarea
                  label="Never include"
                  rows={2}
                  value={editingTemplate.negativePrompt ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, negativePrompt: event.target.value })
                  }
                />
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <Select
                  label="Brand colours"
                  hint="How strictly they bind."
                  value={editingTemplate.paletteMode ?? 'accent'}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, paletteMode: event.target.value })
                  }
                >
                  <option value="accent">As accents</option>
                  <option value="brand">Dominate the frame</option>
                  <option value="free">Ignore them</option>
                </Select>
                <Input
                  label="Palette"
                  hint="Hex, comma separated. Blank uses your branding."
                  value={(editingTemplate.palette ?? []).join(', ')}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, palette: toList(event.target.value) })
                  }
                />
                <Input
                  label="Image size"
                  value={editingTemplate.size ?? '1024x1024'}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, size: event.target.value })
                  }
                />
              </div>

              <div className="flex flex-col gap-2 rounded-md border border-border p-3">
                <label className="flex items-center gap-2 text-sm text-text">
                  <input
                    type="checkbox"
                    checked={editingTemplate.allowText ?? false}
                    onChange={(event) =>
                      setEditingTemplate({ ...editingTemplate, allowText: event.target.checked })
                    }
                  />
                  Allow words inside the image
                </label>
                <p className="text-xs text-text-muted">
                  Off by default: image models still misspell, and a misspelt headline is worse
                  than none.
                </p>
                {editingTemplate.allowText && (
                  <Textarea
                    label="What that text should say"
                    rows={2}
                    value={editingTemplate.textGuidance ?? ''}
                    onChange={(event) =>
                      setEditingTemplate({ ...editingTemplate, textGuidance: event.target.value })
                    }
                  />
                )}
              </div>

              <Textarea
                label="Caption shape"
                hint="The structure captions follow — hook, detail, call to action."
                rows={3}
                value={editingTemplate.captionTemplate ?? ''}
                onChange={(event) =>
                  setEditingTemplate({ ...editingTemplate, captionTemplate: event.target.value })
                }
              />

              <div className="grid gap-4 md:grid-cols-2">
                <Input
                  label="Hashtags"
                  hint="Comma separated."
                  value={(editingTemplate.hashtags ?? []).join(', ')}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, hashtags: toList(event.target.value) })
                  }
                />
                <Input
                  label="Call to action"
                  hint="Overrides the brand default for this kind of post."
                  value={editingTemplate.ctaOverride ?? ''}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, ctaOverride: event.target.value })
                  }
                />
              </div>

              <label className="flex items-center gap-2 text-sm text-text">
                <input
                  type="checkbox"
                  checked={editingTemplate.isDefault ?? false}
                  onChange={(event) =>
                    setEditingTemplate({ ...editingTemplate, isDefault: event.target.checked })
                  }
                />
                Use this when nothing else is chosen
              </label>

              <div className="flex flex-wrap gap-3">
                <Button variant="primary" disabled={savingTemplate} onClick={handleSaveTemplate}>
                  {savingTemplate ? 'Saving…' : 'Save template'}
                </Button>
                <Button variant="secondary" onClick={() => setEditingTemplate(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </Modal>

        <Modal
          open={Boolean(openGeneration) || openingGeneration}
          onClose={() => setOpenGeneration(null)}
          size="lg"
          title={openGeneration?.modality === 'image' ? 'Generated image' : 'Generated text'}
          description={openGeneration?.prompt}
        >
          {openingGeneration ? (
            <Loading label="Opening…" />
          ) : !openGeneration ? null : openGeneration.status !== 'succeeded' ? (
            <Alert tone={openGeneration.status === 'failed' ? 'danger' : 'info'}>
              {openGeneration.errorMessage || `This generation is ${openGeneration.status}.`}
            </Alert>
          ) : (
            <div className="flex flex-col gap-4">
              {(openGeneration.outputs ?? []).length === 0 ? (
                <p className="text-sm text-text-muted">This generation produced nothing.</p>
              ) : (
                (openGeneration.outputs ?? []).map((output, index) => (
                  <div key={index} className="rounded-md border border-border p-3">
                    {openGeneration.modality === 'image' ? (
                      <img
                        src={output}
                        alt={`Generated ${index + 1}`}
                        className="max-w-full rounded"
                      />
                    ) : (
                      <>
                        <p className="whitespace-pre-wrap text-sm text-text">{output}</p>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="mt-3"
                          onClick={() => copy(output)}
                        >
                          Copy
                        </Button>
                      </>
                    )}
                  </div>
                ))
              )}

              {/* What it cost, next to what it produced. */}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                <span>{Number(openGeneration.creditsSpent)} credits charged</span>
                {openGeneration.totalTokens ? <span>{openGeneration.totalTokens} tokens</span> : null}
                {openGeneration.costUsd ? <span>${Number(openGeneration.costUsd).toFixed(4)} cost</span> : null}
                {openGeneration.model ? <span>{openGeneration.model}</span> : null}
                {openGeneration.durationMs ? <span>{Math.round(openGeneration.durationMs / 1000)}s</span> : null}
              </div>
            </div>
          )}
        </Modal>
      </div>
    </>
  );
}
