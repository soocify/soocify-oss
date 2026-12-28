import { DynamicModule, Type } from '@nestjs/common';

export type NestModuleEntry = Type<unknown> | DynamicModule;

/**
 * Hook point for optional add-on NestJS modules.
 *
 * In `soocify-oss` this always returns an empty array so the open-source
 * build has zero dependency on private add-ons. A downstream distribution
 * can override or extend this hook without modifying `app.module.ts`.
 */
export function loadEeModules(): NestModuleEntry[] {
  return [];
}
