'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import { connectSocket } from '@/services/socket';

/**
 * A workspace's lead pipeline (stages) and automations (workflow rules), as the
 * backend keeps them in organizations.settings.inboxLeads.
 */

export type StageKind = 'open' | 'won' | 'lost';
export type StageColor = 'slate' | 'sky' | 'violet' | 'amber' | 'orange' | 'pink' | 'teal' | 'emerald' | 'rose';

export interface LeadStage {
  /** Missing on a stage that has not been saved yet. */
  key: string;
  label: string;
  color: StageColor;
  kind: StageKind;
}

export type WorkflowTrigger = 'lead_created' | 'team_replied' | 'customer_replied' | 'contact_shared' | 'value_added' | 'inactive';
export type FlowConditionKind = 'stage_is' | 'platform_is' | 'source_is' | 'value_at_least' | 'has_email' | 'has_phone';
export type FlowActionKind = 'move_to' | 'assign_to' | 'add_tag';
export type FlowNodeType = 'trigger' | 'condition' | 'action';
export type FlowKind = WorkflowTrigger | FlowConditionKind | FlowActionKind;

/** One box on the workflow canvas. */
export interface FlowNode {
  id: string;
  type: FlowNodeType;
  kind: FlowKind;
  config: Record<string, any>;
  x: number;
  y: number;
}

export interface FlowEdge {
  from: string;
  to: string;
}

/** A workflow: one trigger, then conditions and actions joined by arrows. */
export interface LeadFlow {
  id: string;
  name: string;
  enabled: boolean;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface LeadSettings {
  autoCapture: boolean;
  ignored: string[];
  stages: LeadStage[];
  flows: LeadFlow[];
  /** The settings could not be read; stages are the defaults. */
  loadFailed?: boolean;
}

export interface StepInfo {
  type: FlowNodeType;
  label: string;
  hint: string;
}

/** Every kind of step, as the palette and the boxes describe it. */
export const STEPS: Record<FlowKind, StepInfo> = {
  lead_created: { type: 'trigger', label: 'Lead created', hint: 'A lead is added by hand, saved from a chat, or captured automatically' },
  team_replied: { type: 'trigger', label: 'We reply', hint: 'A teammate or the AI auto-reply answers, or someone emails the lead' },
  customer_replied: { type: 'trigger', label: 'Customer replies', hint: 'They write again in the conversation' },
  contact_shared: { type: 'trigger', label: 'Contact shared', hint: 'They send an email address or phone number' },
  value_added: { type: 'trigger', label: 'Deal value added', hint: 'Someone enters a value on the lead' },
  inactive: { type: 'trigger', label: 'No activity', hint: 'Nothing happens for a number of days (checked hourly)' },
  stage_is: { type: 'condition', label: 'Lead is in stage', hint: 'Continue only for leads in these stages' },
  platform_is: { type: 'condition', label: 'Comes from', hint: 'Continue only for leads from these channels' },
  source_is: { type: 'condition', label: 'Added by', hint: 'Captured automatically, or added by a person' },
  value_at_least: { type: 'condition', label: 'Deal value at least', hint: 'Continue when the deal is worth this much or more' },
  has_email: { type: 'condition', label: 'Has an email', hint: 'Continue when the lead has an email address' },
  has_phone: { type: 'condition', label: 'Has a phone', hint: 'Continue when the lead has a phone number' },
  move_to: { type: 'action', label: 'Move to stage', hint: 'Put the lead in another stage' },
  assign_to: { type: 'action', label: 'Assign to', hint: 'Make a teammate the owner of the lead' },
  add_tag: { type: 'action', label: 'Add tag', hint: 'Label the lead' },
};

export const FLOW_PLATFORMS = ['instagram', 'facebook', 'whatsapp', 'tiktok', 'linkedin', 'twitter', 'youtube', 'threads', 'google_business', 'email'];

/** Literal class names, so Tailwind keeps them. */
export const STAGE_COLORS: Record<StageColor, { text: string; dot: string; soft: string }> = {
  slate: { text: 'text-slate-400', dot: 'bg-slate-400', soft: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  sky: { text: 'text-sky-500', dot: 'bg-sky-500', soft: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  violet: { text: 'text-violet-500', dot: 'bg-violet-500', soft: 'bg-violet-500/15 text-violet-700 dark:text-violet-300' },
  amber: { text: 'text-amber-500', dot: 'bg-amber-500', soft: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  orange: { text: 'text-orange-500', dot: 'bg-orange-500', soft: 'bg-orange-500/15 text-orange-700 dark:text-orange-300' },
  pink: { text: 'text-pink-500', dot: 'bg-pink-500', soft: 'bg-pink-500/15 text-pink-700 dark:text-pink-300' },
  teal: { text: 'text-teal-500', dot: 'bg-teal-500', soft: 'bg-teal-500/15 text-teal-700 dark:text-teal-300' },
  emerald: { text: 'text-emerald-500', dot: 'bg-emerald-500', soft: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  rose: { text: 'text-rose-500', dot: 'bg-rose-500', soft: 'bg-rose-500/15 text-rose-700 dark:text-rose-300' },
};

export const DEFAULT_STAGES: LeadStage[] = [
  { key: 'new', label: 'New', color: 'slate', kind: 'open' },
  { key: 'contacted', label: 'Contacted', color: 'sky', kind: 'open' },
  { key: 'qualified', label: 'Qualified', color: 'violet', kind: 'open' },
  { key: 'negotiation', label: 'Negotiation', color: 'amber', kind: 'open' },
  { key: 'won', label: 'Won', color: 'emerald', kind: 'won' },
  { key: 'lost', label: 'Lost', color: 'rose', kind: 'lost' },
];

export function stageOf(stages: LeadStage[], key: string | null | undefined): LeadStage {
  return (
    stages.find((s) => s.key === key) ?? { key: key || '', label: key ? key.replace(/_/g, ' ') : '—', color: 'slate', kind: 'open' }
  );
}

export function colorOf(stages: LeadStage[], key: string | null | undefined) {
  return STAGE_COLORS[stageOf(stages, key).color] ?? STAGE_COLORS.slate;
}

// --- Shared store: one request for the page and the panel; live on teammates' edits ---

let cache: LeadSettings | null = null;
let inflight: Promise<LeadSettings | null> | null = null;
const listeners = new Set<(s: LeadSettings) => void>();

function normalize(data: any): LeadSettings {
  return {
    autoCapture: Boolean(data?.autoCapture),
    ignored: Array.isArray(data?.ignored) ? data.ignored : [],
    stages: Array.isArray(data?.stages) && data.stages.length ? data.stages : DEFAULT_STAGES,
    flows: Array.isArray(data?.flows) ? data.flows : [],
    ...(data?.loadFailed ? { loadFailed: true } : {}),
  };
}

export function setLeadSettings(data: any): LeadSettings {
  cache = normalize(data);
  listeners.forEach((l) => l(cache!));
  return cache;
}

export function refreshLeadSettings(): Promise<LeadSettings | null> {
  inflight ??= api
    .getInboxLeadSettings()
    .then(({ data }) => setLeadSettings(data))
    .catch(() => (cache ? cache : setLeadSettings({ loadFailed: true })))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The workspace's lead settings; null until loaded (or if they could not be read). */
export function useLeadSettings(): LeadSettings | null {
  const [settings, setSettings] = useState<LeadSettings | null>(cache);
  useEffect(() => {
    listeners.add(setSettings);
    if (!cache) refreshLeadSettings();
    else setSettings(cache);
    const socket = connectSocket();
    const onChanged = (payload: { resources?: string[] }) => {
      if (payload?.resources?.includes('inbox-leads')) refreshLeadSettings();
    };
    socket?.on('org:changed', onChanged);
    return () => {
      listeners.delete(setSettings);
      socket?.off('org:changed', onChanged);
    };
  }, []);
  return settings;
}

export function StageBadge({ stages, status }: { stages: LeadStage[]; status: string }) {
  const stage = stageOf(stages, status);
  const color = STAGE_COLORS[stage.color] ?? STAGE_COLORS.slate;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium ${color.soft}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${color.dot}`} aria-hidden />
      {stage.label}
    </span>
  );
}
