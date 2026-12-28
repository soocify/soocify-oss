# The Soocify design system

Everything the interface is built from: the tokens, the primitives that use them,
and the rules for putting them together. It exists so a new screen can be
assembled rather than styled, and so two screens built a month apart look like
one product.

A live version of this document renders at **`/design-system`** — swatches you
can see, components you can click. Read that for appearance; read this for
reasoning.

---

## 1. The idea in one paragraph

An off-white ground with white surfaces on top, separated by a **thin border
instead of a shadow**. Content sits on the page rather than floating above it,
which is what makes an interface read as calm. Colour is used for meaning —
status, actions, warnings — and almost never for decoration. One brand colour,
Soocify orange (`#f0682a`), for the primary action; a deeper shade (`--brand`)
for link text, where the bright orange would fail contrast.

---

## 2. Tokens

Defined once in `src/app/globals.css`, exposed to Tailwind through `@theme
inline`, and re-declared under `.dark`. **Never write a hex value in a
component.** A colour that only exists in one file cannot be themed, and will be
the one thing that stays light when everything else goes dark.

### Ground and surfaces

| Token | Utility | Use it for |
|---|---|---|
| `--canvas` | `bg-canvas` | The page itself |
| `--surface` | `bg-surface` | Cards, dialogs, anything raised |
| `--surface-muted` | `bg-surface-muted` | Side panels, table headers, hovered rows |
| `--surface-sunken` | `bg-surface-sunken` | Wells, inset areas, code blocks |

### Lines

| Token | Utility | Use it for |
|---|---|---|
| `--border` | `border-border` | Every ordinary divider and card edge |
| `--border-strong` | `border-border-strong` | Hover and focus states, emphasis |

### Text

| Token | Utility | Use it for |
|---|---|---|
| `--text` | `text-text` | Body and headings |
| `--text-muted` | `text-muted` | Secondary text, labels, captions |
| `--text-subtle` | `text-subtle` | Placeholders, disabled, timestamps |
| `--text-inverse` | `text-inverse` | Text on a solid accent |

### Action and brand

| Token | Utility | Use it for |
|---|---|---|
| `--accent` / `--accent-hover` | `bg-accent` | The primary action |
| `--accent-text` | `text-accent-text` | Text **on** the accent (white) |
| `--brand` / `--brand-hover` | `text-brand` | Links, focus rings, the mark |

### Status

Each has a foreground and a surface, so a status can be a word or a whole panel.

| Meaning | Foreground | Surface |
|---|---|---|
| Success | `text-success` | `bg-success-surface` |
| Warning | `text-warning` | `bg-warning-surface` |
| Danger | `text-danger` | `bg-danger-surface` |
| Info | `text-info` | `bg-info-surface` |

### Shape and type

- `--radius` (10px) for controls, `--radius-lg` (14px) for panels, `--radius-full` for pills.
- One shadow, `--shadow-pop`, for things that genuinely float: menus, popovers, modals. Cards do not get one.
- One family: Inter, with the system stack behind it.

---

## 3. Primitives

All exported from `@/components/ui`. One import path, on purpose: it makes it
obvious when a page reaches for something the set does not have — which is the
moment to add it here rather than invent a one-off in the corner of a page.

| Primitive | What it is | Notes |
|---|---|---|
| `Button` | Four variants: `primary`, `secondary`, `ghost`, `danger` | One primary action per view |
| `IconButton` | Icon-only control | `label` is **required** — an unnamed icon is a mystery to anyone not looking at it |
| `Input`, `Textarea`, `Select`, `Field` | Form controls | `Field` generates the id and wires the label, so that cannot be forgotten one input at a time |
| `Switch`, `Checkbox` | Toggles | `Switch` takes `onChange(next: boolean)`, not an event |
| `Card`, `CardHeader`, `CardBody` | The standard surface | Border, not shadow |
| `PageHeader` | Title + description, optionally an action | Every page opens with one |
| `SettingRow` | A labelled row with a control on the right | The settings pattern, stated once |
| `StatTile`, `StatGrid` | A headline figure and its label | Clickable tiles render as buttons, so they are reachable by keyboard |
| `Table`, `THead`, `TBody`, `TR`, `TH`, `TD` | Tables | `TR interactive` for clickable rows |
| `Pagination` | Page control | Renders nothing at one page |
| `Badge` | Status pill | Tones: `neutral`, `success`, `warning`, `danger`, `info` |
| `Alert` | A message with a tone and optional `onClose` | |
| `Modal` | Dialog with `title`, `description`, `footer` | Primary action last, where the eye ends up |
| `Dropdown`, `MenuItem`, `MenuDivider` | Menus | |
| `Tooltip` | Hover label | Never the only place information appears |
| `Tabs` | Tab bar | Addressed by **id**, never by index |
| `Avatar`, `Spinner`, `Loading`, `EmptyState` | | |

---

## 4. Rules that are not obvious

**A table with no rows is not a table.** Render `EmptyState` instead of a header
over an empty body. Four pages shipped with that bug; it reads as broken rather
than as "nothing here yet".

**Tabs are addressed by name.** Index-based tabs point at the wrong panel the
moment one is conditionally hidden — which happens as soon as a page varies by
permission or account type.

**Say why something is disabled.** A greyed-out button with no reason beside it
reads as broken. Put the reason in a tooltip *and* in text.

**Colour is never the only signal.** A status is a word in a `Badge`, not a bare
coloured dot.

**Wide content scrolls inside its own box** — `overflow-x-auto` on the table
wrapper. The page itself must never scroll sideways.

**Destructive actions confirm with the app's own dialog**, via `useConfirm()`.
Never `window.confirm`: it blocks the page, stalls realtime updates, and is
stamped with the hostname.

---

## 5. Converting a screen from MUI

The migration is partway through. Both systems are in the app, and the MUI
palette in `ThemeContext` mirrors these tokens value-for-value so the two cannot
drift while that lasts. **MUI icons stay** — they are plain SVG components with
no theme coupling.

| MUI | Replace with |
|---|---|
| `Box`, `Stack`, `Grid`, `Container` | `div` + Tailwind (`flex`, `grid gap-4`, `mx-auto max-w-7xl`) |
| `Typography` | A real element — `h1`, `p`, `span` — with `text-text` / `text-muted` |
| `Paper`, `Card`, `CardContent` | `Card` + `CardBody` |
| `Chip` | `Badge` with a tone |
| `Dialog` and friends | `Modal` |
| `TextField` | `Input` or `Textarea` |
| `Select` + `MenuItem` | `Select` + native `option` |
| `FormControlLabel` + `Switch` | `SettingRow` + `Switch` |
| `CircularProgress` | `Spinner`, or `Loading` for a whole panel |
| `LinearProgress` | `ProgressBar` |
| `TablePagination` | `Pagination` |
| `Skeleton` | `animate-pulse rounded bg-surface-sunken` |
| `alpha(color, n)` | A token — `bg-surface-muted`, `border-border` |
| `useTheme()` | Nothing. Tokens flip with the theme on their own |

Per-page colour helpers (`getStatusColor` returning `'error' | 'default'`)
become tone helpers returning `'danger' | 'neutral'`. Keep them next to the
component that uses them.

### Still to replace

Three packages have no Tailwind equivalent and block removing `@mui/material`
entirely: `@mui/x-date-pickers` (one use left), `@mui/x-data-grid`, and
`notistack`.

---

## 6. Adding to the set

Add a primitive when the same markup appears a third time. Two copies is a
coincidence; three is a pattern. Put it in `src/components/ui/`, export it from
the index, and give it a comment saying what it is *for* — not what it does,
which the code already says.
