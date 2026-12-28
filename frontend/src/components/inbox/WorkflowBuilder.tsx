'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import api from '@/services/api';
import { useTheme } from '@/contexts/ThemeContext';
import { getPlatformName } from '@/config/platforms';
import {
  AccountTree as StageIcon,
  Add as AddIcon,
  AlternateEmail as ContactIcon,
  ArrowForward as MoveIcon,
  AttachMoney as MoneyIcon,
  AutoAwesome as SourceIcon,
  ChatBubbleOutline as CustomerIcon,
  Close as CloseIcon,
  ContentCopy as CopyIcon,
  DeleteOutline as DeleteIcon,
  Email as EmailIcon,
  Forum as ReplyIcon,
  HourglassEmpty as InactiveIcon,
  LocalOffer as TagIcon,
  Person as AssignIcon,
  PersonAdd as CreatedIcon,
  Phone as PhoneIcon,
  Public as PlatformIcon,
} from '@/components/icons';
import { Alert, Button, IconButton, Input, Select, Switch } from '@/components/ui';
import {
  FLOW_PLATFORMS,
  STAGE_COLORS,
  STEPS,
  type FlowKind,
  type FlowNodeType,
  type LeadFlow,
  type LeadStage,
  setLeadSettings,
  stageOf,
} from './leadStages';

/* -------------------------------------------------------------------------------------------------
 * Lead automations, drawn like n8n: one trigger, then conditions and actions joined by arrows.
 * The server runs every path from the trigger: a condition that fails stops its path.
 * ----------------------------------------------------------------------------------------------- */

interface Member {
  id: string;
  name: string;
}

type StepData = { type: FlowNodeType; kind: FlowKind; config: Record<string, any> };
type StepNode = Node<StepData, 'step'>;

const ICONS: Record<FlowKind, React.ComponentType<{ fontSize?: 'small' | 'inherit' | 'medium' }>> = {
  lead_created: CreatedIcon,
  team_replied: ReplyIcon,
  customer_replied: CustomerIcon,
  contact_shared: ContactIcon,
  value_added: MoneyIcon,
  inactive: InactiveIcon,
  stage_is: StageIcon,
  platform_is: PlatformIcon,
  source_is: SourceIcon,
  value_at_least: MoneyIcon,
  has_email: EmailIcon,
  has_phone: PhoneIcon,
  move_to: MoveIcon,
  assign_to: AssignIcon,
  add_tag: TagIcon,
};

/** Colour per kind of step: trigger (start), condition (if), action (then). */
const TYPE_STYLE: Record<FlowNodeType, { badge: string; icon: string; ring: string; label: string }> = {
  trigger: { badge: 'text-brand', icon: 'bg-brand/15 text-brand', ring: 'ring-brand', label: 'When' },
  condition: { badge: 'text-amber-500', icon: 'bg-amber-500/15 text-amber-500', ring: 'ring-amber-500', label: 'If' },
  action: { badge: 'text-sky-500', icon: 'bg-sky-500/15 text-sky-500', ring: 'ring-sky-500', label: 'Then' },
};

const DEFAULT_CONFIG: Partial<Record<FlowKind, Record<string, any>>> = {
  inactive: { days: 7 },
  stage_is: { stages: [] },
  platform_is: { platforms: [] },
  source_is: { source: 'auto' },
  value_at_least: { amount: 10000 },
  move_to: { stage: '' },
  assign_to: { userId: '' },
  add_tag: { tag: '' },
};

const EDGE_DEFAULTS = {
  type: 'smoothstep',
  markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
  style: { strokeWidth: 2 },
} as const;

let seq = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++seq).toString(36)}`;

/** Lets the boxes reach the builder: names for summaries, and the "+" after a step. */
const BuilderContext = createContext<{
  stages: LeadStage[];
  members: Member[];
  onAddAfter: (id: string) => void;
}>({ stages: [], members: [], onAddAfter: () => undefined });

/** Short text under a step's title: what it is set to, or what is missing. */
function summary(data: StepData, stages: LeadStage[], members: Member[]): { text: string; missing: boolean } {
  const c = data.config || {};
  switch (data.kind) {
    case 'inactive':
      return { text: `For ${c.days ?? 7} day${Number(c.days) === 1 ? '' : 's'}`, missing: false };
    case 'stage_is': {
      const list = (c.stages || []).map((k: string) => stageOf(stages, k).label);
      return list.length ? { text: list.join(' or '), missing: false } : { text: 'Pick stages', missing: true };
    }
    case 'platform_is': {
      const list = (c.platforms || []).map((p: string) => getPlatformName(p));
      return list.length ? { text: list.join(', '), missing: false } : { text: 'Pick channels', missing: true };
    }
    case 'source_is':
      return { text: c.source === 'manual' ? 'A person' : 'Automatic capture', missing: false };
    case 'value_at_least':
      return { text: `${Number(c.amount || 0).toLocaleString()} or more`, missing: false };
    case 'move_to':
      return c.stage && stages.some((s) => s.key === c.stage)
        ? { text: stageOf(stages, c.stage).label, missing: false }
        : { text: 'Pick a stage', missing: true };
    case 'assign_to': {
      const member = members.find((m) => m.id === c.userId);
      return member ? { text: member.name, missing: false } : { text: 'Pick a teammate', missing: true };
    }
    case 'add_tag':
      return c.tag ? { text: `“${c.tag}”`, missing: false } : { text: 'Type a tag', missing: true };
    default:
      return { text: STEPS[data.kind].hint, missing: false };
  }
}

/** One box on the canvas. */
function StepBox({ id, data, selected }: NodeProps<StepNode>) {
  const { stages, members, onAddAfter } = useContext(BuilderContext);
  const style = TYPE_STYLE[data.type];
  const Icon = ICONS[data.kind];
  const info = summary(data, stages, members);
  const stageColor = data.kind === 'move_to' && data.config.stage ? STAGE_COLORS[stageOf(stages, data.config.stage).color] : null;
  return (
    <div
      className={`group relative w-[230px] rounded-xl border bg-surface shadow-sm transition ${
        selected ? `ring-2 ${style.ring} border-transparent` : info.missing ? 'border-danger/60' : 'border-border'
      }`}
    >
      {data.type !== 'trigger' && (
        <Handle type="target" position={Position.Left} className="!h-3 !w-3 !border-2 !border-surface !bg-muted" />
      )}
      <div className="flex items-center gap-3 p-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${style.icon}`}>
          <Icon fontSize="small" />
        </span>
        <div className="min-w-0 flex-1">
          <div className={`text-[10px] font-semibold uppercase tracking-wider ${style.badge}`}>{style.label}</div>
          <div className="truncate text-[13px] font-semibold text-text">{STEPS[data.kind].label}</div>
          <div className={`flex items-center gap-1 truncate text-[12px] ${info.missing ? 'text-danger' : 'text-muted'}`}>
            {stageColor && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${stageColor.dot}`} aria-hidden />}
            <span className="truncate">{info.text}</span>
          </div>
        </div>
      </div>
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !border-2 !border-surface !bg-muted" />
      {data.type === 'condition' && (
        <span className="pointer-events-none absolute -right-7 top-1/2 -translate-y-[130%] text-[10px] font-medium text-success">yes</span>
      )}
      <button
        type="button"
        aria-label="Add a step after this one"
        title="Add a step after this one"
        onClick={(e) => {
          e.stopPropagation();
          onAddAfter(id);
        }}
        className="nodrag absolute -right-11 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-muted opacity-0 shadow-sm transition hover:border-brand hover:text-brand group-hover:opacity-100"
      >
        <AddIcon fontSize="inherit" />
      </button>
    </div>
  );
}

const NODE_TYPES = { step: StepBox };

// --- Conversions between saved workflows and the canvas ------------------------------------------

function toCanvas(flow: LeadFlow): { nodes: StepNode[]; edges: Edge[] } {
  return {
    nodes: flow.nodes.map((n) => ({
      id: n.id,
      type: 'step',
      position: { x: n.x, y: n.y },
      data: { type: n.type, kind: n.kind, config: n.config ?? {} },
    })),
    edges: flow.edges.map((e) => ({ id: `${e.from}->${e.to}`, source: e.from, target: e.to, ...EDGE_DEFAULTS })),
  };
}

function fromCanvas(flow: LeadFlow, nodes: StepNode[], edges: Edge[]): LeadFlow {
  return {
    ...flow,
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.type,
      kind: n.data.kind,
      config: n.data.config,
      x: Math.round(n.position.x),
      y: Math.round(n.position.y),
    })),
    edges: edges.map((e) => ({ from: e.source, to: e.target })),
  };
}

/** Problems that stop a workflow from saving, in plain words. */
function problems(flow: LeadFlow, stages: LeadStage[], members: Member[]): string[] {
  const out: string[] = [];
  const triggers = flow.nodes.filter((n) => n.type === 'trigger');
  if (!triggers.length) out.push('Add a trigger: what starts this workflow.');
  if (triggers.length > 1) out.push('A workflow has one trigger. Remove the extra one, or make a second workflow.');
  const missing = flow.nodes.filter((n) => summary({ type: n.type, kind: n.kind, config: n.config }, stages, members).missing);
  if (missing.length) out.push(`${missing.length} step${missing.length === 1 ? ' needs' : 's need'} setting up (marked in red).`);
  if (triggers.length === 1 && flow.nodes.length > 1 && !flow.edges.some((e) => e.from === triggers[0].id)) {
    out.push('Draw an arrow from the trigger to the next step.');
  }
  return out;
}

// --- Templates ---------------------------------------------------------------------------------

function template(kind: 'reply' | 'hot' | 'followup' | 'giveup' | 'whatsapp', stages: LeadStage[], members: Member[]): LeadFlow {
  const has = (k: string) => (stages.some((s) => s.key === k) ? k : '');
  const lost = stages.find((s) => s.kind === 'lost')?.key ?? '';
  const me = members[0]?.id ?? '';
  const node = (id: string, type: FlowNodeType, k: FlowKind, config: Record<string, any>, x: number, y = 0) => ({ id, type, kind: k, config, x, y });
  const chain = (name: string, nodes: LeadFlow['nodes'], edges: Array<[string, string]>): LeadFlow => ({
    id: newId('flow'),
    name,
    enabled: true,
    nodes,
    edges: edges.map(([from, to]) => ({ from, to })),
  });
  switch (kind) {
    case 'reply':
      return chain(
        'Reply moves New → Contacted',
        [
          node('t', 'trigger', 'team_replied', {}, 0),
          node('c', 'condition', 'stage_is', { stages: [stages[0]?.key].filter(Boolean) }, 320),
          node('a', 'action', 'move_to', { stage: has('contacted') }, 640),
        ],
        [['t', 'c'], ['c', 'a']],
      );
    case 'hot':
      return chain(
        'Hot lead',
        [
          node('t', 'trigger', 'value_added', {}, 0, 80),
          node('c', 'condition', 'value_at_least', { amount: 50000 }, 320, 80),
          node('a1', 'action', 'move_to', { stage: has('negotiation') }, 640, 0),
          node('a2', 'action', 'assign_to', { userId: me }, 640, 110),
          node('a3', 'action', 'add_tag', { tag: 'hot' }, 640, 220),
        ],
        [['t', 'c'], ['c', 'a1'], ['c', 'a2'], ['c', 'a3']],
      );
    case 'followup':
      return chain(
        'Follow up quiet leads',
        [
          node('t', 'trigger', 'inactive', { days: 3 }, 0),
          node('c', 'condition', 'stage_is', { stages: [has('contacted')].filter(Boolean) }, 320),
          node('a', 'action', 'add_tag', { tag: 'follow up' }, 640),
        ],
        [['t', 'c'], ['c', 'a']],
      );
    case 'giveup':
      return chain(
        'Close leads that went silent',
        [node('t', 'trigger', 'inactive', { days: 30 }, 0), node('a', 'action', 'move_to', { stage: lost }, 320)],
        [['t', 'a']],
      );
    case 'whatsapp':
      return chain(
        'WhatsApp leads to an owner',
        [
          node('t', 'trigger', 'lead_created', {}, 0),
          node('c', 'condition', 'platform_is', { platforms: ['whatsapp'] }, 320),
          node('a', 'action', 'assign_to', { userId: me }, 640),
        ],
        [['t', 'c'], ['c', 'a']],
      );
  }
}

const TEMPLATES: Array<{ id: Parameters<typeof template>[0]; label: string; hint: string }> = [
  { id: 'reply', label: 'Reply moves New → Contacted', hint: 'The classic first step' },
  { id: 'hot', label: 'Hot lead', hint: 'Big deal value: Negotiation, owner, tag' },
  { id: 'followup', label: 'Follow up quiet leads', hint: 'Tag contacted leads after 3 quiet days' },
  { id: 'giveup', label: 'Close silent leads', hint: 'Move to Lost after 30 days' },
  { id: 'whatsapp', label: 'WhatsApp leads to an owner', hint: 'Assign new WhatsApp leads' },
];

// --- The builder ---------------------------------------------------------------------------------

export function WorkflowBuilder({
  open,
  onClose,
  flows: savedFlows,
  stages,
  members,
  canManage,
}: {
  open: boolean;
  onClose: () => void;
  flows: LeadFlow[];
  stages: LeadStage[];
  members: Member[];
  canManage: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-canvas" role="dialog" aria-modal="true" aria-label="Lead automations">
      <ReactFlowProvider>
        <Builder onClose={onClose} savedFlows={savedFlows} stages={stages} members={members} canManage={canManage} />
      </ReactFlowProvider>
    </div>
  );
}

function Builder({
  onClose,
  savedFlows,
  stages,
  members,
  canManage,
}: {
  onClose: () => void;
  savedFlows: LeadFlow[];
  stages: LeadStage[];
  members: Member[];
  canManage: boolean;
}) {
  const { mode } = useTheme();
  const flowApi = useReactFlow<StepNode, Edge>();
  const [flows, setFlows] = useState<LeadFlow[]>(() => savedFlows.map((f) => structuredClone(f)));
  const [activeId, setActiveId] = useState<string | null>(savedFlows[0]?.id ?? null);
  const [nodes, setNodes, onNodesChange] = useNodesState<StepNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [addAfter, setAddAfter] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const loadedRef = useRef<string | null>(null);

  const active = flows.find((f) => f.id === activeId) ?? null;

  // Load a workflow onto the canvas when it is picked.
  useEffect(() => {
    if (!active || loadedRef.current === active.id) return;
    loadedRef.current = active.id;
    const canvas = toCanvas(active);
    setNodes(canvas.nodes);
    setEdges(canvas.edges);
    setAddAfter(null);
    setConfirmDelete(false);
    requestAnimationFrame(() => flowApi.fitView({ padding: 0.3, maxZoom: 1.1, duration: 200 }));
  }, [active, setNodes, setEdges, flowApi]);

  // Keep the list in step with the canvas (names, step counts, problems, saving).
  useEffect(() => {
    if (!activeId || loadedRef.current !== activeId) return;
    setFlows((list) => list.map((f) => (f.id === activeId ? fromCanvas(f, nodes, edges) : f)));
  }, [nodes, edges, activeId]);

  const dirty = useMemo(() => JSON.stringify(flows) !== JSON.stringify(savedFlows), [flows, savedFlows]);
  const selected = nodes.find((n) => n.selected) ?? null;

  const patchActive = (patch: Partial<LeadFlow>) =>
    setFlows((list) => list.map((f) => (f.id === activeId ? { ...f, ...patch } : f)));

  const addFlow = (flow: LeadFlow) => {
    setFlows((list) => [...list, flow]);
    loadedRef.current = null;
    setActiveId(flow.id);
  };

  const duplicateFlow = () => {
    if (!active) return;
    addFlow({ ...structuredClone(active), id: newId('flow'), name: `${active.name} (copy)`.slice(0, 80) });
  };

  const deleteFlow = () => {
    if (!active) return;
    const rest = flows.filter((f) => f.id !== active.id);
    setFlows(rest);
    loadedRef.current = null;
    setActiveId(rest[0]?.id ?? null);
    if (!rest.length) {
      setNodes([]);
      setEdges([]);
    }
    setConfirmDelete(false);
  };

  /** Arrows: into a step once, never into the trigger, never round in a loop. */
  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      if (!c.source || !c.target || c.source === c.target) return false;
      const target = nodes.find((n) => n.id === c.target);
      if (!target || target.data.type === 'trigger') return false;
      if (edges.some((e) => e.target === c.target)) return false;
      // Would this arrow lead back to where it starts?
      const stack = [c.target];
      const seen = new Set<string>();
      while (stack.length) {
        const id = stack.pop()!;
        if (id === c.source) return false;
        if (seen.has(id)) continue;
        seen.add(id);
        edges.filter((e) => e.source === id).forEach((e) => stack.push(e.target));
      }
      return true;
    },
    [nodes, edges],
  );

  const onConnect = useCallback(
    (c: Connection) => setEdges((list) => addEdge({ ...c, id: `${c.source}->${c.target}`, ...EDGE_DEFAULTS }, list)),
    [setEdges],
  );

  /** Put a step on the canvas: at a drop point, or after the chosen step with an arrow. */
  const addStep = (kind: FlowKind, at?: { x: number; y: number }) => {
    if (!active) return;
    const info = STEPS[kind];
    if (info.type === 'trigger' && nodes.some((n) => n.data.type === 'trigger')) {
      setError('A workflow has one trigger. Remove the current one first, or make a new workflow.');
      return;
    }
    const after = nodes.find((n) => n.id === addAfter) ?? (at ? null : [...nodes].sort((a, b) => b.position.x - a.position.x)[0]);
    const siblings = after ? edges.filter((e) => e.source === after.id).length : 0;
    const position = at ?? (after ? { x: after.position.x + 320, y: after.position.y + siblings * 120 } : { x: 0, y: 0 });
    const id = newId(info.type.slice(0, 4));
    const node: StepNode = {
      id,
      type: 'step',
      position,
      selected: true,
      data: { type: info.type, kind, config: structuredClone(DEFAULT_CONFIG[kind] ?? {}) },
    };
    setNodes((list) => [...list.map((n) => ({ ...n, selected: false })), node]);
    if (after && info.type !== 'trigger' && !at) {
      setEdges((list) => [...list, { id: `${after.id}->${id}`, source: after.id, target: id, ...EDGE_DEFAULTS }]);
    }
    setAddAfter(null);
  };

  const updateSelected = (config: Record<string, any>) => {
    if (!selected) return;
    setNodes((list) => list.map((n) => (n.id === selected.id ? { ...n, data: { ...n.data, config: { ...n.data.config, ...config } } } : n)));
  };

  const removeSelected = () => {
    if (!selected) return;
    setNodes((list) => list.filter((n) => n.id !== selected.id));
    setEdges((list) => list.filter((e) => e.source !== selected.id && e.target !== selected.id));
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const kind = e.dataTransfer.getData('application/x-soocify-step') as FlowKind;
    if (!kind || !STEPS[kind]) return;
    const position = flowApi.screenToFlowPosition({ x: e.clientX - 115, y: e.clientY - 30 });
    addStep(kind, position);
  };

  const save = async () => {
    const broken = flows.map((f) => ({ f, list: problems(f, stages, members) })).find((x) => x.list.length);
    if (broken) {
      loadedRef.current = null;
      setActiveId(broken.f.id);
      setError(`${broken.f.name}: ${broken.list[0]}`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { data } = await api.updateInboxLeadSettings({ flows });
      const next = setLeadSettings(data);
      setFlows(next.flows.map((f) => structuredClone(f)));
      onClose();
    } catch (err: any) {
      const message = err?.response?.data?.message;
      setError(Array.isArray(message) ? message.join(', ') : message || 'Could not save the workflows');
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty && canManage && !confirmClose) {
      setConfirmClose(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const activeProblems = active ? problems(active, stages, members) : [];
  const addAfterNode = nodes.find((n) => n.id === addAfter);

  return (
    <BuilderContext.Provider value={{ stages, members, onAddAfter: (id) => setAddAfter(id) }}>
      {/* Top bar */}
      <header className="flex items-center gap-3 border-b border-border bg-surface px-4 py-3">
        <IconButton label="Close" onClick={requestClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
        <div className="mr-auto">
          <h2 className="text-[15px] font-semibold text-text">Lead automations</h2>
          <p className="text-[12px] text-muted">Draw what happens to a lead: a trigger, then conditions and actions joined by arrows.</p>
        </div>
        {confirmClose && (
          <span className="flex items-center gap-2 text-[13px] text-warning">
            Unsaved changes.
            <Button size="sm" variant="ghost" onClick={onClose}>
              Discard
            </Button>
          </span>
        )}
        {canManage ? (
          <Button variant="primary" onClick={save} loading={saving} disabled={!dirty}>
            Save workflows
          </Button>
        ) : (
          <span className="text-[12px] text-muted">Only workspace admins can change automations.</span>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Workflows */}
        <aside className="flex w-[260px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-border bg-surface p-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold uppercase tracking-wider text-muted">Workflows</span>
            {canManage && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  addFlow({
                    id: newId('flow'),
                    name: 'New workflow',
                    enabled: true,
                    nodes: [{ id: newId('trig'), type: 'trigger', kind: 'team_replied', config: {}, x: 0, y: 0 }],
                    edges: [],
                  })
                }
              >
                <AddIcon fontSize="small" /> New
              </Button>
            )}
          </div>
          {flows.length === 0 && <p className="text-[13px] text-muted">No workflows yet. Start from a template below.</p>}
          <ul className="flex flex-col gap-1">
            {flows.map((f) => {
              const issues = problems(f, stages, members).length;
              return (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => {
                      loadedRef.current = null;
                      setActiveId(f.id);
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors ${
                      f.id === activeId ? 'bg-surface-muted text-text' : 'text-muted hover:bg-surface-muted/60 hover:text-text'
                    }`}
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${f.enabled ? 'bg-success' : 'bg-muted/50'}`} aria-label={f.enabled ? 'On' : 'Off'} />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    {issues > 0 ? (
                      <span className="text-[11px] text-danger">fix</span>
                    ) : (
                      <span className="text-[11px] text-muted">{f.nodes.length}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {canManage && (
            <div className="mt-2 border-t border-border pt-3">
              <span className="text-[12px] font-semibold uppercase tracking-wider text-muted">Templates</span>
              <div className="mt-2 flex flex-col gap-1.5">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => addFlow(template(t.id, stages, members))}
                    className="rounded-lg border border-dashed border-border px-2.5 py-2 text-left transition-colors hover:border-brand"
                  >
                    <div className="text-[13px] font-medium text-text">{t.label}</div>
                    <div className="text-[12px] text-muted">{t.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        {/* Canvas */}
        <main className="relative flex min-w-0 flex-1 flex-col">
          {active ? (
            <>
              <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2">
                <Input
                  aria-label="Workflow name"
                  value={active.name}
                  maxLength={80}
                  disabled={!canManage}
                  onChange={(e) => patchActive({ name: e.target.value })}
                  fieldClassName="w-[280px]"
                />
                <label className="flex items-center gap-2 text-[13px] text-muted">
                  <Switch checked={active.enabled} onChange={(on) => patchActive({ enabled: on })} disabled={!canManage} label="Workflow on" />
                  {active.enabled ? 'On' : 'Off'}
                </label>
                <span className="ml-auto flex items-center gap-1">
                  {canManage && (
                    <>
                      <IconButton label="Duplicate workflow" onClick={duplicateFlow}>
                        <CopyIcon fontSize="small" />
                      </IconButton>
                      {confirmDelete ? (
                        <span className="flex items-center gap-1 text-[13px]">
                          Delete this workflow?
                          <Button size="sm" variant="danger" onClick={deleteFlow}>
                            Delete
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                            Keep
                          </Button>
                        </span>
                      ) : (
                        <IconButton label="Delete workflow" onClick={() => setConfirmDelete(true)}>
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      )}
                    </>
                  )}
                </span>
              </div>
              {(error || activeProblems.length > 0) && (
                <div className="flex flex-col gap-2 px-4 pt-3">
                  {error && (
                    <Alert tone="danger" onClose={() => setError(null)}>
                      {error}
                    </Alert>
                  )}
                  {activeProblems.length > 0 && <Alert tone="warning">{activeProblems.join(' ')}</Alert>}
                </div>
              )}
              <div ref={wrapperRef} className="min-h-0 flex-1" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
                <ReactFlow<StepNode, Edge>
                  nodes={nodes}
                  edges={edges}
                  nodeTypes={NODE_TYPES}
                  onNodesChange={canManage ? onNodesChange : undefined}
                  onEdgesChange={canManage ? onEdgesChange : undefined}
                  onConnect={canManage ? onConnect : undefined}
                  isValidConnection={isValidConnection}
                  onPaneClick={() => setAddAfter(null)}
                  nodesDraggable={canManage}
                  nodesConnectable={canManage}
                  elementsSelectable
                  deleteKeyCode={canManage ? ['Backspace', 'Delete'] : null}
                  defaultEdgeOptions={EDGE_DEFAULTS}
                  colorMode={mode === 'dark' ? 'dark' : 'light'}
                  fitView
                  minZoom={0.3}
                  maxZoom={1.6}
                  proOptions={{ hideAttribution: true }}
                  style={{ background: 'transparent' }}
                >
                  <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
                  <Controls showInteractive={false} position="bottom-left" />
                  <MiniMap pannable zoomable position="bottom-right" className="!bg-surface" />
                </ReactFlow>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
              <div className="text-[15px] font-semibold text-text">No workflow selected</div>
              <p className="max-w-sm text-[13px] text-muted">Make a new workflow, or start from a template on the left.</p>
            </div>
          )}
        </main>

        {/* Palette or step settings */}
        {active && canManage && (
          <aside className="flex w-[290px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-border bg-surface p-4">
            {selected && !addAfter ? (
              <StepSettings
                node={selected}
                stages={stages}
                members={members}
                onChange={updateSelected}
                onRemove={removeSelected}
                onAddAfter={() => setAddAfter(selected.id)}
              />
            ) : (
              <Palette
                addAfterLabel={addAfterNode ? STEPS[addAfterNode.data.kind].label : null}
                hasTrigger={nodes.some((n) => n.data.type === 'trigger')}
                onPick={(kind) => addStep(kind)}
                onCancel={() => setAddAfter(null)}
              />
            )}
          </aside>
        )}
      </div>
    </BuilderContext.Provider>
  );
}

function Palette({
  addAfterLabel,
  hasTrigger,
  onPick,
  onCancel,
}: {
  addAfterLabel: string | null;
  hasTrigger: boolean;
  onPick: (kind: FlowKind) => void;
  onCancel: () => void;
}) {
  const groups: Array<{ type: FlowNodeType; title: string }> = [
    { type: 'trigger', title: 'Triggers · when' },
    { type: 'condition', title: 'Conditions · if' },
    { type: 'action', title: 'Actions · then' },
  ];
  return (
    <>
      <div>
        <div className="text-[14px] font-semibold text-text">{addAfterLabel ? `Add after “${addAfterLabel}”` : 'Add a step'}</div>
        <p className="mt-0.5 text-[12px] text-muted">
          {addAfterLabel ? 'Pick a step; it is joined with an arrow.' : 'Click to add, or drag onto the canvas. Drag from a dot to draw an arrow.'}
        </p>
        {addAfterLabel && (
          <button type="button" onClick={onCancel} className="mt-1 text-[12px] text-brand hover:underline">
            Cancel
          </button>
        )}
      </div>
      {groups.map((g) => (
        <div key={g.type} className="flex flex-col gap-1.5">
          <span className={`text-[11px] font-semibold uppercase tracking-wider ${TYPE_STYLE[g.type].badge}`}>{g.title}</span>
          {(Object.keys(STEPS) as FlowKind[])
            .filter((k) => STEPS[k].type === g.type)
            .map((k) => {
              const Icon = ICONS[k];
              const disabled = g.type === 'trigger' && (hasTrigger || Boolean(addAfterLabel));
              return (
                <button
                  key={k}
                  type="button"
                  draggable={!disabled}
                  disabled={disabled}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-soocify-step', k);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={() => onPick(k)}
                  title={disabled ? 'A workflow has one trigger' : STEPS[k].hint}
                  className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-surface-muted/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${TYPE_STYLE[g.type].icon}`}>
                    <Icon fontSize="small" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-text">{STEPS[k].label}</span>
                    <span className="block truncate text-[11px] text-muted">{STEPS[k].hint}</span>
                  </span>
                </button>
              );
            })}
        </div>
      ))}
    </>
  );
}

function StepSettings({
  node,
  stages,
  members,
  onChange,
  onRemove,
  onAddAfter,
}: {
  node: StepNode;
  stages: LeadStage[];
  members: Member[];
  onChange: (config: Record<string, any>) => void;
  onRemove: () => void;
  onAddAfter: () => void;
}) {
  const { kind, type, config } = node.data;
  const style = TYPE_STYLE[type];
  const Icon = ICONS[kind];
  const toggle = (key: 'stages' | 'platforms', value: string) => {
    const list: string[] = config[key] || [];
    onChange({ [key]: list.includes(value) ? list.filter((v) => v !== value) : [...list, value] });
  };
  const chip = (on: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
      on ? 'border-brand bg-brand/10 text-text' : 'border-border text-muted hover:text-text'
    }`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${style.icon}`}>
          <Icon fontSize="small" />
        </span>
        <div>
          <div className={`text-[10px] font-semibold uppercase tracking-wider ${style.badge}`}>{style.label}</div>
          <div className="text-[14px] font-semibold text-text">{STEPS[kind].label}</div>
          <p className="text-[12px] text-muted">{STEPS[kind].hint}.</p>
        </div>
      </div>

      {kind === 'inactive' && (
        <Input
          label="Days without activity"
          type="number"
          min={1}
          max={365}
          value={config.days ?? 7}
          onChange={(e) => onChange({ days: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })}
          hint="No messages either way, and no stage change by a person."
        />
      )}

      {kind === 'stage_is' && (
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-text">Continue for leads in</span>
          <div className="flex flex-wrap gap-1.5">
            {stages.map((s) => (
              <button key={s.key} type="button" aria-pressed={(config.stages || []).includes(s.key)} onClick={() => toggle('stages', s.key)} className={chip((config.stages || []).includes(s.key))}>
                <span className={`h-1.5 w-1.5 rounded-full ${STAGE_COLORS[s.color]?.dot}`} aria-hidden />
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-[12px] text-muted">Naming a Won or Lost stage here lets a later step move those leads.</p>
        </div>
      )}

      {kind === 'platform_is' && (
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-text">Continue for leads from</span>
          <div className="flex flex-wrap gap-1.5">
            {FLOW_PLATFORMS.map((p) => (
              <button key={p} type="button" aria-pressed={(config.platforms || []).includes(p)} onClick={() => toggle('platforms', p)} className={chip((config.platforms || []).includes(p))}>
                {getPlatformName(p)}
              </button>
            ))}
          </div>
        </div>
      )}

      {kind === 'source_is' && (
        <Select label="Added by" value={config.source ?? 'auto'} onChange={(e) => onChange({ source: e.target.value })}>
          <option value="auto">Automatic capture</option>
          <option value="manual">A person</option>
        </Select>
      )}

      {kind === 'value_at_least' && (
        <Input
          label="Deal value at least"
          type="number"
          min={0}
          value={config.amount ?? 0}
          onChange={(e) => onChange({ amount: Math.max(0, Number(e.target.value) || 0) })}
          hint="Compared with the lead's value, whatever its currency."
        />
      )}

      {kind === 'move_to' && (
        <Select label="Move the lead to" value={config.stage ?? ''} onChange={(e) => onChange({ stage: e.target.value })}>
          <option value="">Choose a stage…</option>
          {stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </Select>
      )}

      {kind === 'assign_to' && (
        <Select label="Assign the lead to" value={config.userId ?? ''} onChange={(e) => onChange({ userId: e.target.value })}>
          <option value="">Choose a teammate…</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      )}

      {kind === 'add_tag' && (
        <Input label="Tag" value={config.tag ?? ''} maxLength={40} placeholder="e.g. hot" onChange={(e) => onChange({ tag: e.target.value })} />
      )}

      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <Button onClick={onAddAfter}>
          <AddIcon fontSize="small" /> Add a step after this
        </Button>
        <Button variant="ghost" onClick={onRemove}>
          <DeleteIcon fontSize="small" /> Remove this step
        </Button>
        <p className="text-[12px] text-muted">Tip: select an arrow and press Delete to remove it.</p>
      </div>
    </div>
  );
}
