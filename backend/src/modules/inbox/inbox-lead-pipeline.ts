import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';

/**
 * A workspace's sales pipeline: the stages a lead moves through, and the workflow
 * rules that move it on their own ("when we reply, New → Contacted").
 *
 * Both live in organizations.settings.inboxLeads, so a workspace can rename, add,
 * reorder and remove stages without a schema change: a lead's status is the stage key.
 */

/** What a stage means for reporting: still in play, a sale, or a lost lead. */
export type LeadStageKind = 'open' | 'won' | 'lost';

export interface LeadStage {
  /** Stored on the lead (inbox_leads.status, up to 20 characters). Never changes once made. */
  key: string;
  label: string;
  /** One of STAGE_COLORS. */
  color: string;
  kind: LeadStageKind;
}

/** What starts a workflow. */
export type LeadWorkflowTrigger =
  /** A lead was saved: by hand, from a conversation, or captured automatically. */
  | 'lead_created'
  /** The team (or the AI auto-reply) answered in the lead's conversation, or emailed the lead. */
  | 'team_replied'
  /** The customer wrote again. */
  | 'customer_replied'
  /** The customer shared an email address or phone number. */
  | 'contact_shared'
  /** A deal value was entered on the lead. */
  | 'value_added'
  /** Nothing happened for `days` days. Checked every hour. */
  | 'inactive';

export const LEAD_WORKFLOW_TRIGGERS: LeadWorkflowTrigger[] = [
  'lead_created',
  'team_replied',
  'customer_replied',
  'contact_shared',
  'value_added',
  'inactive',
];

export type FlowConditionKind = 'stage_is' | 'platform_is' | 'source_is' | 'value_at_least' | 'has_email' | 'has_phone';
export type FlowActionKind = 'move_to' | 'assign_to' | 'add_tag';
export const FLOW_CONDITIONS: FlowConditionKind[] = ['stage_is', 'platform_is', 'source_is', 'value_at_least', 'has_email', 'has_phone'];
export const FLOW_ACTIONS: FlowActionKind[] = ['move_to', 'assign_to', 'add_tag'];

/**
 * One box on the workflow canvas. A workflow has exactly one trigger; arrows lead from
 * it through conditions (a path stops at a condition that does not hold) to actions.
 */
export interface FlowNode {
  id: string;
  type: 'trigger' | 'condition' | 'action';
  kind: LeadWorkflowTrigger | FlowConditionKind | FlowActionKind;
  config: Record<string, any>;
  x: number;
  y: number;
}

export interface FlowEdge {
  from: string;
  to: string;
}

/** A workflow, drawn as boxes and arrows (like n8n). */
export interface LeadFlow {
  id: string;
  name: string;
  enabled: boolean;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** The old list-style rule (before the canvas); still read so saved rules carry over. */
export interface LegacyWorkflow {
  id?: string;
  trigger: LeadWorkflowTrigger;
  from?: string[];
  to: string;
  days?: number;
  enabled?: boolean;
}

export const STAGE_COLORS = ['slate', 'sky', 'violet', 'amber', 'orange', 'pink', 'teal', 'emerald', 'rose'] as const;

export const DEFAULT_STAGES: LeadStage[] = [
  { key: 'new', label: 'New', color: 'slate', kind: 'open' },
  { key: 'contacted', label: 'Contacted', color: 'sky', kind: 'open' },
  { key: 'qualified', label: 'Qualified', color: 'violet', kind: 'open' },
  { key: 'negotiation', label: 'Negotiation', color: 'amber', kind: 'open' },
  { key: 'won', label: 'Won', color: 'emerald', kind: 'won' },
  { key: 'lost', label: 'Lost', color: 'rose', kind: 'lost' },
];

const LEGACY_DEFAULT: LegacyWorkflow[] = [{ id: 'default-contacted', trigger: 'team_replied', from: ['new'], to: 'contacted', enabled: true }];

export const MAX_STAGES = 12;
export const MAX_FLOWS = 20;
export const MAX_FLOW_NODES = 40;

/** Stages as stored, or the defaults; tolerant of anything odd in old settings. */
export function readStages(raw: unknown): LeadStage[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_STAGES.map((s) => ({ ...s }));
  const stages = raw
    .filter((s: any) => s && typeof s.key === 'string' && typeof s.label === 'string')
    .map((s: any) => ({
      key: s.key,
      label: s.label,
      color: (STAGE_COLORS as readonly string[]).includes(s.color) ? s.color : 'slate',
      kind: s.kind === 'won' || s.kind === 'lost' ? s.kind : 'open',
    })) as LeadStage[];
  return stages.length ? stages : DEFAULT_STAGES.map((s) => ({ ...s }));
}

/**
 * The workspace's workflows as stored; or, for a workspace that never saved any, its old
 * list-style rules (or the default "we reply: New → Contacted") turned into flows.
 * Never throws: anything broken is dropped or blanked so the canvas can show it.
 */
export function readFlows(raw: unknown, legacy: unknown, stages: LeadStage[]): LeadFlow[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((f) => {
      try {
        return [parseFlow(f, stages, false)];
      } catch {
        return [];
      }
    });
  }
  const rules = (Array.isArray(legacy) ? legacy : LEGACY_DEFAULT) as LegacyWorkflow[];
  const keys = new Set(stages.map((s) => s.key));
  return rules
    .filter((r) => r && LEAD_WORKFLOW_TRIGGERS.includes(r.trigger) && keys.has(r.to))
    .map((r, i) => legacyToFlow(r, stages, i));
}

/** An old rule as a flow: trigger → (lead is in …) → move to …, laid out left to right. */
export function legacyToFlow(rule: LegacyWorkflow, stages: LeadStage[], index = 0): LeadFlow {
  const label = (key: string) => stages.find((s) => s.key === key)?.label ?? key;
  const from = (rule.from || []).filter((k) => stages.some((s) => s.key === k));
  const nodes: FlowNode[] = [
    { id: 'trigger', type: 'trigger', kind: rule.trigger, config: rule.trigger === 'inactive' ? { days: clampDays(rule.days) } : {}, x: 0, y: 0 },
  ];
  const edges: FlowEdge[] = [];
  let last = 'trigger';
  if (from.length) {
    nodes.push({ id: 'stage', type: 'condition', kind: 'stage_is', config: { stages: from }, x: 300, y: 0 });
    edges.push({ from: last, to: 'stage' });
    last = 'stage';
  }
  nodes.push({ id: 'move', type: 'action', kind: 'move_to', config: { stage: rule.to }, x: from.length ? 600 : 300, y: 0 });
  edges.push({ from: last, to: 'move' });
  return {
    id: String(rule.id || `flow-${index + 1}`).slice(0, 64),
    name: `${from.length ? from.map(label).join(' or ') + ' → ' : ''}${label(rule.to)}`.slice(0, 80),
    enabled: rule.enabled !== false,
    nodes,
    edges,
  };
}

/** Checks the workflows from the canvas; throws a message the person can act on. */
export function normalizeFlows(input: unknown[], stages: LeadStage[]): LeadFlow[] {
  if (!Array.isArray(input)) throw new BadRequestException('Workflows must be a list.');
  if (input.length > MAX_FLOWS) throw new BadRequestException(`Up to ${MAX_FLOWS} workflows.`);
  const ids = new Set<string>();
  return input.map((raw) => {
    const flow = parseFlow(raw, stages, true);
    if (ids.has(flow.id)) flow.id = randomUUID();
    ids.add(flow.id);
    return flow;
  });
}

const ID = /^[\w-]{1,64}$/;

/**
 * One workflow, checked. Strict (saving): any problem throws, naming the workflow.
 * Lenient (reading): a stage that no longer exists is blanked and the rest kept.
 */
export function parseFlow(raw: any, stages: LeadStage[], strict: boolean): LeadFlow {
  const name = String(raw?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80) || 'Untitled workflow';
  const fail = (message: string): never => {
    throw new BadRequestException(`${name}: ${message}`);
  };
  const keys = new Set(stages.map((s) => s.key));
  const rawNodes: any[] = Array.isArray(raw?.nodes) ? raw.nodes : [];
  if (rawNodes.length > MAX_FLOW_NODES) fail(`a workflow has up to ${MAX_FLOW_NODES} steps.`);

  const nodes: FlowNode[] = [];
  const nodeIds = new Set<string>();
  for (const n of rawNodes) {
    const id = typeof n?.id === 'string' && ID.test(n.id) && !nodeIds.has(n.id) ? n.id : null;
    if (!id) {
      if (strict) fail('a step has a missing or repeated id.');
      continue;
    }
    const type = n.type;
    const config: Record<string, any> = {};
    const c = n.config && typeof n.config === 'object' ? n.config : {};
    if (type === 'trigger') {
      if (!LEAD_WORKFLOW_TRIGGERS.includes(n.kind)) fail('pick what starts the workflow.');
      if (n.kind === 'inactive') config.days = clampDays(c.days);
    } else if (type === 'condition') {
      if (!FLOW_CONDITIONS.includes(n.kind)) fail('unknown condition.');
      if (n.kind === 'stage_is') {
        config.stages = Array.from(new Set((Array.isArray(c.stages) ? c.stages : []).filter((k: unknown) => typeof k === 'string' && keys.has(k))));
        if (strict && !config.stages.length) fail('the "Lead is in stage" step needs at least one stage.');
      } else if (n.kind === 'platform_is') {
        config.platforms = Array.from(new Set((Array.isArray(c.platforms) ? c.platforms : []).filter((p: unknown) => typeof p === 'string' && /^[a-z_]{2,30}$/.test(p)))).slice(0, 20);
        if (strict && !config.platforms.length) fail('the "Comes from" step needs at least one platform.');
      } else if (n.kind === 'source_is') {
        config.source = c.source === 'manual' ? 'manual' : 'auto';
      } else if (n.kind === 'value_at_least') {
        const amount = Number(c.amount);
        if (strict && !(Number.isFinite(amount) && amount >= 0)) fail('the deal value step needs an amount.');
        config.amount = Number.isFinite(amount) && amount >= 0 ? Math.min(amount, 9_999_999_999) : 0;
      }
    } else if (type === 'action') {
      if (!FLOW_ACTIONS.includes(n.kind)) fail('unknown action.');
      if (n.kind === 'move_to') {
        config.stage = typeof c.stage === 'string' && keys.has(c.stage) ? c.stage : '';
        if (strict && !config.stage) fail('the "Move to stage" step needs a stage.');
      } else if (n.kind === 'assign_to') {
        config.userId = typeof c.userId === 'string' && /^[0-9a-f-]{36}$/i.test(c.userId) ? c.userId : '';
        if (strict && !config.userId) fail('the "Assign to" step needs a teammate.');
      } else if (n.kind === 'add_tag') {
        config.tag = String(c.tag ?? '').trim().slice(0, 40);
        if (strict && !config.tag) fail('the "Add tag" step needs a tag.');
      }
    } else {
      if (strict) fail('unknown step.');
      continue;
    }
    nodeIds.add(id);
    nodes.push({ id, type, kind: n.kind, config, x: clampXY(n.x), y: clampXY(n.y) });
  }

  const triggers = nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) fail(triggers.length ? 'a workflow has one trigger.' : 'add a trigger: what starts this workflow.');

  const edges: FlowEdge[] = [];
  const incoming = new Set<string>();
  const seen = new Set<string>();
  for (const e of Array.isArray(raw?.edges) ? raw.edges : []) {
    const ok =
      e && nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to && triggers[0].id !== e.to && !seen.has(`${e.from}>${e.to}`);
    if (!ok) {
      if (strict) fail('an arrow points nowhere, back to the trigger, or is repeated.');
      continue;
    }
    // A step follows one arrow only, so each path from the trigger is clear.
    if (incoming.has(e.to)) {
      if (strict) fail('a step can have only one arrow coming into it.');
      continue;
    }
    incoming.add(e.to);
    seen.add(`${e.from}>${e.to}`);
    edges.push({ from: e.from, to: e.to });
  }
  if (hasCycle(nodes, edges)) fail('arrows go round in a loop.');

  return {
    id: typeof raw?.id === 'string' && ID.test(raw.id) ? raw.id : randomUUID(),
    name,
    enabled: raw?.enabled !== false,
    nodes,
    edges,
  };
}

/** Teammates a workflow assigns leads to (checked against the workspace on save). */
export function assigneesOf(flows: LeadFlow[]): string[] {
  return Array.from(new Set(flows.flatMap((f) => f.nodes.filter((n) => n.kind === 'assign_to' && n.config.userId).map((n) => n.config.userId))));
}

/** What a lead looks like to the workflow engine. */
export interface LeadFacts {
  status: string;
  platform: string | null;
  source: string;
  value: string | number | null;
  email: string | null;
  phone: string | null;
}

/** What the workflows decided for one lead. */
export interface FlowEffect {
  status?: string;
  assignTo?: string;
  tags: string[];
}

/**
 * Runs the workflows started by `trigger` on one lead. Each path from the trigger is
 * followed in order (top to bottom on the canvas): a condition that does not hold stops
 * that path. The first stage move and the first assignment win; tags add up.
 *
 * Safety: a lead in a Won or Lost stage is only moved if a "Lead is in stage" step on
 * that path names its stage.
 */
export function runFlows(
  trigger: LeadWorkflowTrigger,
  lead: LeadFacts,
  stages: LeadStage[],
  flows: LeadFlow[],
  matches: (node: FlowNode) => boolean = () => true,
): FlowEffect {
  const effect: FlowEffect = { tags: [] };
  const current = stages.find((s) => s.key === lead.status);
  for (const flow of flows) {
    if (!flow.enabled) continue;
    const start = flow.nodes.find((n) => n.type === 'trigger');
    if (!start || start.kind !== trigger || !matches(start)) continue;
    const byId = new Map(flow.nodes.map((n) => [n.id, n]));
    const children = (id: string) =>
      flow.edges
        .filter((e) => e.from === id)
        .map((e) => byId.get(e.to)!)
        .filter(Boolean)
        .sort((a, b) => a.y - b.y || a.x - b.x);
    const walk = (node: FlowNode, named: Set<string>) => {
      if (node.type === 'condition') {
        if (!holds(node, lead)) return;
        if (node.kind === 'stage_is') named = new Set([...named, ...node.config.stages]);
      } else if (node.type === 'action') {
        if (node.kind === 'move_to') {
          const to = node.config.stage;
          const movable = current?.kind === 'open' || named.has(lead.status);
          if (!effect.status && to && to !== lead.status && movable && stages.some((s) => s.key === to)) effect.status = to;
        } else if (node.kind === 'assign_to' && node.config.userId) {
          effect.assignTo ??= node.config.userId;
        } else if (node.kind === 'add_tag' && node.config.tag && !effect.tags.includes(node.config.tag)) {
          effect.tags.push(node.config.tag);
        }
      }
      for (const next of children(node.id)) walk(next, named);
    };
    walk(start, new Set());
  }
  return effect;
}

function holds(node: FlowNode, lead: LeadFacts): boolean {
  switch (node.kind) {
    case 'stage_is':
      return (node.config.stages as string[]).includes(lead.status);
    case 'platform_is':
      return Boolean(lead.platform) && (node.config.platforms as string[]).includes(lead.platform!);
    case 'source_is':
      return lead.source === node.config.source;
    case 'value_at_least':
      return lead.value != null && Number(lead.value) >= Number(node.config.amount);
    case 'has_email':
      return Boolean(lead.email);
    case 'has_phone':
      return Boolean(lead.phone);
    default:
      return false;
  }
}

function hasCycle(nodes: FlowNode[], edges: FlowEdge[]): boolean {
  const indegree = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const queue = nodes.filter((n) => !indegree.get(n.id)).map((n) => n.id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift()!;
    visited++;
    for (const e of edges) {
      if (e.from !== id) continue;
      indegree.set(e.to, indegree.get(e.to)! - 1);
      if (!indegree.get(e.to)) queue.push(e.to);
    }
  }
  return visited !== nodes.length;
}

function clampXY(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(-20000, Math.min(20000, n)) : 0;
}

/** "Follow up" → "follow_up": a key made from a label, unique among `taken`. */
export function stageKey(label: string, taken: Set<string>): string {
  const base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 16) || 'stage';
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 16)}_${n}`;
  return key;
}

/**
 * Checks a new stage list. Stages without a key are new and get one from their label.
 * Needs one open stage at least (new leads land in the first one, so it must be open).
 */
export function normalizeStages(input: Array<Partial<LeadStage>>, current: LeadStage[]): LeadStage[] {
  if (!Array.isArray(input) || input.length === 0) throw new BadRequestException('Keep at least one stage.');
  if (input.length > MAX_STAGES) throw new BadRequestException(`A pipeline has up to ${MAX_STAGES} stages.`);
  const currentKeys = new Set(current.map((s) => s.key));
  const taken = new Set<string>();
  const labels = new Set<string>();
  const out: LeadStage[] = [];
  for (const raw of input) {
    const label = String(raw?.label ?? '').trim().replace(/\s+/g, ' ');
    if (!label) throw new BadRequestException('Every stage needs a name.');
    if (label.length > 40) throw new BadRequestException(`"${label.slice(0, 40)}…" is too long; stage names are up to 40 characters.`);
    if (labels.has(label.toLowerCase())) throw new BadRequestException(`There are two stages called "${label}".`);
    labels.add(label.toLowerCase());
    let key = typeof raw?.key === 'string' ? raw.key : '';
    // A key must be an existing stage's, or a fresh one we make; never one typed in.
    if (!key || !(currentKeys.has(key) || DEFAULT_STAGES.some((s) => s.key === key)) || taken.has(key)) {
      key = stageKey(label, new Set([...taken, ...currentKeys]));
    }
    taken.add(key);
    out.push({
      key,
      label,
      color: (STAGE_COLORS as readonly string[]).includes(String(raw?.color)) ? String(raw!.color) : 'slate',
      kind: raw?.kind === 'won' || raw?.kind === 'lost' ? raw.kind : 'open',
    });
  }
  if (out[0].kind !== 'open') throw new BadRequestException('The first stage is where new leads land, so it must be an open stage (not won or lost).');
  return out;
}

function clampDays(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : 7;
}
