'use client';

import { useState } from 'react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  Loading,
  Modal,
  PageHeader,
  Pagination,
  ProgressBar,
  SegmentedControl,
  Select,
  SettingRow,
  Spinner,
  StatGrid,
  StatTile,
  Switch,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
  Textarea,
  Tooltip,
} from '@/components/ui';
import {
  Delete as DeleteIcon,
  Edit as EditIcon,
  TrendingUp as TrendingUpIcon,
} from '@/components/icons';

/**
 * The design system, rendered.
 *
 * DESIGN_SYSTEM.md explains the reasoning; this page shows the result. It is
 * built from the same primitives every other screen uses, so it cannot drift
 * from them — a component that breaks here is broken everywhere.
 */
export default function DesignSystemPage() {
  const [tab, setTab] = useState('colour');
  const [modalOpen, setModalOpen] = useState(false);
  const [switched, setSwitched] = useState(true);
  const [checked, setChecked] = useState(false);
  const [segment, setSegment] = useState('all');
  const [page, setPage] = useState(0);

  return (
    <>
      <div className="mx-auto w-full max-w-5xl px-4 py-6">
        <PageHeader
          title="Design system"
          description="The tokens and primitives Soocify is built from. Reasoning lives in DESIGN_SYSTEM.md."
          className="mb-6"
        />

        <Tabs
          items={[
            { id: 'colour', label: 'Colour' },
            { id: 'components', label: 'Components' },
            { id: 'patterns', label: 'Patterns' },
          ]}
          value={tab}
          onChange={setTab}
          className="mb-6"
        />

        {tab === 'colour' && (
          <div className="space-y-6">
            <Section
              title="Ground and surfaces"
              note="An off-white ground with white surfaces on top, separated by a thin border rather than a shadow."
            >
              <div className="grid gap-3 sm:grid-cols-4">
                <Swatch name="canvas" className="bg-canvas" />
                <Swatch name="surface" className="bg-surface" />
                <Swatch name="surface-muted" className="bg-surface-muted" />
                <Swatch name="surface-sunken" className="bg-surface-sunken" />
              </div>
            </Section>

            <Section title="Text" note="Four weights of emphasis, no more.">
              <div className="space-y-1">
                <p className="text-text">text-text — body and headings</p>
                <p className="text-muted">text-muted — secondary, labels, captions</p>
                <p className="text-subtle">text-subtle — placeholders, timestamps</p>
              </div>
            </Section>

            <Section
              title="Status"
              note="Each has a foreground and a surface, so a status can be a word or a whole panel."
            >
              <div className="mb-3 flex flex-wrap gap-2">
                <Badge tone="neutral">neutral</Badge>
                <Badge tone="success">success</Badge>
                <Badge tone="warning">warning</Badge>
                <Badge tone="danger">danger</Badge>
                <Badge tone="info">info</Badge>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Alert tone="success">Something worked.</Alert>
                <Alert tone="warning">Something needs attention.</Alert>
                <Alert tone="danger" title="Something failed">
                  With a title, when the first line needs to carry.
                </Alert>
                <Alert tone="info">Something worth knowing.</Alert>
              </div>
            </Section>
          </div>
        )}

        {tab === 'components' && (
          <div className="space-y-6">
            <Section title="Buttons" note="One primary action per view. The rest are quieter.">
              <div className="flex flex-wrap items-center gap-2">
                <Button>Primary</Button>
                <Button variant="secondary">Secondary</Button>
                <Button variant="ghost">Ghost</Button>
                <Button variant="danger">Danger</Button>
                <Button disabled>Disabled</Button>
                <Button size="sm">Small</Button>
                <Tooltip title="Edit">
                  <IconButton label="Edit">
                    <EditIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Delete">
                  <IconButton label="Delete">
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </div>
            </Section>

            <Section title="Form controls" note="Field wires each label to its control, so it cannot be forgotten.">
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="Name" placeholder="Bibash Poudel" />
                <Input label="Email" type="email" hint="We only use it to sign you in." />
                <Select label="Account type">
                  <option>Creator</option>
                  <option>Company</option>
                  <option>Agency</option>
                </Select>
                <Input label="With an error" error="That subdomain is taken." />
                <Textarea label="Description" rows={3} className="sm:col-span-2" />
              </div>

              <div className="mt-4 space-y-2">
                <SettingRow
                  title="Require approval"
                  description="Posts wait for sign-off before they go out."
                  control={<Switch checked={switched} onChange={setSwitched} label="Require approval" />}
                />
                <Checkbox
                  checked={checked}
                  onChange={setChecked}
                  label="I have read the privacy policy"
                />
                <SegmentedControl
                  value={segment}
                  onChange={setSegment}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'scheduled', label: 'Scheduled' },
                    { value: 'draft', label: 'Drafts' },
                  ]}
                />
              </div>
            </Section>

            <Section title="Figures" note="Every admin screen opens with a row of these.">
              <StatGrid>
                <StatTile label="Total revenue" value="$0" tone="success" icon={<TrendingUpIcon />} />
                <StatTile label="Posts this month" value="128" tone="brand" />
                <StatTile label="Awaiting approval" value="3" tone="warning" />
                <StatTile label="Failed" value="0" tone="danger" />
              </StatGrid>
            </Section>

            <Section title="Feedback">
              <div className="flex flex-wrap items-center gap-6">
                <Spinner />
                <Avatar name="Bibash Poudel" />
                <div className="w-48">
                  <ProgressBar value={62} />
                </div>
              </div>
              <div className="mt-4 rounded-lg border border-border">
                <Loading label="Loading…" />
              </div>
            </Section>

            <Section title="Overlays">
              <Button onClick={() => setModalOpen(true)}>Open a modal</Button>
              <Modal
                open={modalOpen}
                onClose={() => setModalOpen(false)}
                title="Delete this post?"
                description="This cannot be undone."
                footer={
                  <>
                    <Button variant="secondary" onClick={() => setModalOpen(false)}>
                      Cancel
                    </Button>
                    <Button variant="danger" onClick={() => setModalOpen(false)}>
                      Delete
                    </Button>
                  </>
                }
              >
                <p className="text-sm text-muted">
                  The primary action sits last, where the eye ends up.
                </p>
              </Modal>
            </Section>
          </div>
        )}

        {tab === 'patterns' && (
          <div className="space-y-6">
            <Section
              title="A table"
              note="Wide content scrolls inside its own box. The page never scrolls sideways."
            >
              <div className="overflow-x-auto">
                <Table>
                  <THead>
                    <TR>
                      <TH>Organization</TH>
                      <TH>Plan</TH>
                      <TH>Status</TH>
                      <TH align="right">Amount</TH>
                    </TR>
                  </THead>
                  <TBody>
                    <TR interactive>
                      <TD>Bibash</TD>
                      <TD>
                        <Badge tone="info">Creator Free</Badge>
                      </TD>
                      <TD>
                        <Badge tone="success">Active</Badge>
                      </TD>
                      <TD align="right">$0</TD>
                    </TR>
                    <TR interactive>
                      <TD>Sunim Company</TD>
                      <TD>
                        <Badge tone="info">Agency Starter</Badge>
                      </TD>
                      <TD>
                        <Badge tone="warning">Trial</Badge>
                      </TD>
                      <TD align="right">$99</TD>
                    </TR>
                  </TBody>
                </Table>
              </div>
              <Pagination page={page} pageCount={4} onChange={setPage} className="mt-4" />
            </Section>

            <Section
              title="Nothing to show"
              note="A table with no rows is not a table. Four pages shipped with a header sitting over an empty body, which reads as broken rather than as 'nothing here yet'."
            >
              <EmptyState
                title="No invoices yet"
                description="Figures appear once an invoice is marked paid."
                action={<Button size="sm">Raise an invoice</Button>}
              />
            </Section>

            <Section
              title="A disabled action"
              note="A greyed-out button with no reason beside it reads as broken. Say why, in a tooltip and in text."
            >
              <Tooltip title="Choose at least one platform to publish to.">
                <span>
                  <Button disabled>Publish now</Button>
                </span>
              </Tooltip>
              <p className="mt-2 text-xs text-muted">
                Choose at least one platform to publish to.
              </p>
            </Section>
          </div>
        )}
      </div>
    </>
  );
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader title={title} description={note} />
      <CardBody>{children}</CardBody>
    </Card>
  );
}

/** A colour, with the utility that produces it — so it can be copied, not guessed. */
function Swatch({ name, className }: { name: string; className: string }) {
  return (
    <div>
      <div className={`h-16 rounded-lg border border-border ${className}`} />
      <p className="mt-1 font-mono text-xs text-muted">bg-{name}</p>
    </div>
  );
}
