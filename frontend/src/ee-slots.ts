/**
 * Extension hook points for optional add-on packages (empty in soocify-oss).
 *
 * Open-core rule: shared frontend code reads from these slots so optional
 * add-ons can register extra routes, sidebar items, and settings panels
 * without editing shared files.
 */
import type React from 'react';
import type { NavItem } from '@/components/layouts/DashboardSidebar';
import type { SettingsNavGroup } from '@/components/layouts/SettingsSidebar';

export interface EeRouteSlot {
  /** URL pathname prefix handled by the add-on (e.g. "/my-extension"). */
  path: string;
  /** Human-readable title for navigation or breadcrumbs. */
  title: string;
  /** Lazy or direct component renderer for the route. */
  component: React.ComponentType;
}

export interface EeSidebarSlot {
  /** Which sidebar section the items append to. */
  section: 'primary' | 'content' | 'manage';
  items: NavItem[];
}

export interface EeSettingsPanelSlot {
  /** Matches `SettingsNavItem.key` in one of `eeSettingsGroups`. */
  key: string;
  render: () => React.ReactNode;
}

export interface EeSlots {
  routes: EeRouteSlot[];
  sidebar: EeSidebarSlot[];
  settingsGroups: SettingsNavGroup[];
  settingsPanels: EeSettingsPanelSlot[];
}

const registry: EeSlots = {
  routes: [],
  sidebar: [],
  settingsGroups: [],
  settingsPanels: [],
};

/**
 * Registers additional UI slots from an optional add-on package.
 * Called only by add-on entrypoints; never invoked in plain OSS builds.
 */
export function registerEeSlots(partial: Partial<EeSlots>): void {
  if (partial.routes?.length) {
    registry.routes.push(...partial.routes);
  }
  if (partial.sidebar?.length) {
    registry.sidebar.push(...partial.sidebar);
  }
  if (partial.settingsGroups?.length) {
    registry.settingsGroups.push(...partial.settingsGroups);
  }
  if (partial.settingsPanels?.length) {
    registry.settingsPanels.push(...partial.settingsPanels);
  }
}

/** Returns a read-only snapshot of all registered extension slots. */
export function getEeSlots(): Readonly<EeSlots> {
  return registry;
}

export const eeRoutes: readonly EeRouteSlot[] = registry.routes;
export const eeSidebarSlots: readonly EeSidebarSlot[] = registry.sidebar;
export const eeSettingsGroups: readonly SettingsNavGroup[] = registry.settingsGroups;
export const eeSettingsPanels: readonly EeSettingsPanelSlot[] = registry.settingsPanels;
