import {
  DEFAULT_STAGES,
  LeadFacts,
  LeadFlow,
  normalizeFlows,
  normalizeStages,
  readFlows,
  readStages,
  runFlows,
  stageKey,
} from './inbox-lead-pipeline';

const lead = (patch: Partial<LeadFacts> = {}): LeadFacts => ({
  status: 'new',
  platform: 'instagram',
  source: 'auto',
  value: null,
  email: null,
  phone: null,
  ...patch,
});

const USER = '11111111-1111-4111-8111-111111111111';

/** trigger → value ≥ 1000 → [move to negotiation, assign]; trigger → has phone → tag. */
const branching: LeadFlow = {
  id: 'f1',
  name: 'Hot lead',
  enabled: true,
  nodes: [
    { id: 't', type: 'trigger', kind: 'customer_replied', config: {}, x: 0, y: 0 },
    { id: 'v', type: 'condition', kind: 'value_at_least', config: { amount: 1000 }, x: 300, y: 0 },
    { id: 'm', type: 'action', kind: 'move_to', config: { stage: 'negotiation' }, x: 600, y: 0 },
    { id: 'a', type: 'action', kind: 'assign_to', config: { userId: USER }, x: 600, y: 150 },
    { id: 'p', type: 'condition', kind: 'has_phone', config: {}, x: 300, y: 300 },
    { id: 'g', type: 'action', kind: 'add_tag', config: { tag: 'call back' }, x: 600, y: 300 },
  ],
  edges: [
    { from: 't', to: 'v' },
    { from: 'v', to: 'm' },
    { from: 'v', to: 'a' },
    { from: 't', to: 'p' },
    { from: 'p', to: 'g' },
  ],
};

describe('lead pipeline', () => {
  it('defaults to six stages with Negotiation, and New → Contacted when the team replies', () => {
    const stages = readStages(undefined);
    expect(stages.map((s) => s.key)).toEqual(['new', 'contacted', 'qualified', 'negotiation', 'won', 'lost']);
    const flows = readFlows(undefined, undefined, stages);
    expect(flows).toHaveLength(1);
    expect(flows[0].nodes.map((n) => n.kind)).toEqual(['team_replied', 'stage_is', 'move_to']);
    expect(runFlows('team_replied', lead(), stages, flows).status).toBe('contacted');
    expect(runFlows('team_replied', lead({ status: 'contacted' }), stages, flows).status).toBeUndefined();
    expect(runFlows('customer_replied', lead(), stages, flows).status).toBeUndefined();
  });

  it('carries old list-style rules over as flows', () => {
    const flows = readFlows(undefined, [{ trigger: 'inactive', from: [], to: 'lost', days: 14 }], DEFAULT_STAGES);
    expect(flows[0].nodes).toMatchObject([
      { type: 'trigger', kind: 'inactive', config: { days: 14 } },
      { type: 'action', kind: 'move_to', config: { stage: 'lost' } },
    ]);
  });

  it('follows every branch; conditions stop a path; first move and assignment win; tags add up', () => {
    expect(runFlows('customer_replied', lead({ value: 5000, phone: '+977' }), DEFAULT_STAGES, [branching])).toEqual({
      status: 'negotiation',
      assignTo: USER,
      tags: ['call back'],
    });
    expect(runFlows('customer_replied', lead({ value: 10 }), DEFAULT_STAGES, [branching])).toEqual({ tags: [] });
    expect(runFlows('customer_replied', lead({ value: 5000 }), DEFAULT_STAGES, [{ ...branching, enabled: false }])).toEqual({ tags: [] });
  });

  it('never moves a won or lost lead unless a stage step names it', () => {
    expect(runFlows('customer_replied', lead({ status: 'won', value: 5000 }), DEFAULT_STAGES, [branching]).status).toBeUndefined();
    const reopen: LeadFlow = {
      id: 'f2',
      name: 'Reopen',
      enabled: true,
      nodes: [
        { id: 't', type: 'trigger', kind: 'customer_replied', config: {}, x: 0, y: 0 },
        { id: 's', type: 'condition', kind: 'stage_is', config: { stages: ['lost'] }, x: 300, y: 0 },
        { id: 'm', type: 'action', kind: 'move_to', config: { stage: 'contacted' }, x: 600, y: 0 },
      ],
      edges: [
        { from: 't', to: 's' },
        { from: 's', to: 'm' },
      ],
    };
    expect(runFlows('customer_replied', lead({ status: 'lost' }), DEFAULT_STAGES, [reopen]).status).toBe('contacted');
  });

  it('checks flows from the canvas', () => {
    const base = { name: 'X', nodes: branching.nodes, edges: branching.edges };
    expect(normalizeFlows([base], DEFAULT_STAGES)[0].nodes).toHaveLength(6);
    expect(() => normalizeFlows([{ ...base, nodes: branching.nodes.slice(1) }], DEFAULT_STAGES)).toThrow('add a trigger');
    expect(() => normalizeFlows([{ ...base, edges: [...base.edges, { from: 'm', to: 't' }] }], DEFAULT_STAGES)).toThrow('arrow');
    expect(() => normalizeFlows([{ ...base, edges: [...base.edges, { from: 'p', to: 'm' }] }], DEFAULT_STAGES)).toThrow('only one arrow');
    expect(() =>
      normalizeFlows(
        [{ ...base, nodes: [...base.nodes.slice(0, 2), { ...base.nodes[2], config: { stage: 'mars' } }, ...base.nodes.slice(3)] }],
        DEFAULT_STAGES,
      ),
    ).toThrow('X: the "Move to stage" step needs a stage');
    const loop = {
      name: 'Loop',
      nodes: [
        { id: 't', type: 'trigger', kind: 'team_replied' },
        { id: 'a', type: 'action', kind: 'add_tag', config: { tag: 'a' } },
        { id: 'b', type: 'action', kind: 'add_tag', config: { tag: 'b' } },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' },
      ],
    };
    expect(() => normalizeFlows([loop], DEFAULT_STAGES)).toThrow('loop');
  });

  it('blanks a removed stage when reading, instead of losing the workflow', () => {
    const stages = DEFAULT_STAGES.filter((s) => s.key !== 'negotiation');
    const [flow] = readFlows([branching], null, stages);
    expect(flow.nodes.find((n) => n.id === 'm')!.config.stage).toBe('');
  });

  it('makes keys for new stages and keeps existing ones', () => {
    const stages = normalizeStages(
      [{ key: 'new', label: 'Inquiry' }, { label: 'Site visit', color: 'teal' }, { label: 'Won', key: 'won', kind: 'won' }],
      DEFAULT_STAGES,
    );
    expect(stages.map((s) => s.key)).toEqual(['new', 'site_visit', 'won']);
    expect(stageKey('New', new Set(['new']))).toBe('new_2');
    expect(normalizeStages([{ key: 'hacked_key', label: 'Fresh' }], DEFAULT_STAGES)[0].key).toBe('fresh');
  });

  it('refuses bad stage lists', () => {
    expect(() => normalizeStages([], DEFAULT_STAGES)).toThrow('at least one');
    expect(() => normalizeStages([{ label: 'A' }, { label: 'a' }], DEFAULT_STAGES)).toThrow('two stages');
    expect(() => normalizeStages([{ label: 'Won', kind: 'won' }], DEFAULT_STAGES)).toThrow('first stage');
  });
});
