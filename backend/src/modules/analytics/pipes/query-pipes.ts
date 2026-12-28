import {
  BadRequestException,
  ExecutionContext,
  Injectable,
  PipeTransform,
  createParamDecorator,
} from '@nestjs/common';
import { PlatformType } from '../../../common/enums';

/**
 * An optional date in a query string. Absent stays absent; anything that does not
 * parse is a 400 rather than an "Invalid Date" reaching the database.
 */
@Injectable()
export class OptionalDatePipe implements PipeTransform<unknown, string | undefined> {
  constructor(private readonly name = 'date') {}

  transform(value: unknown): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || value.length > 64 || Number.isNaN(new Date(value).getTime())) {
      throw new BadRequestException(`${this.name} must be a valid ISO date`);
    }
    return value;
  }
}

/** An optional integer in a query string, kept within [min, max]. */
@Injectable()
export class OptionalIntPipe implements PipeTransform<unknown, number | undefined> {
  constructor(
    private readonly name: string,
    private readonly min: number,
    private readonly max: number,
  ) {}

  transform(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(n) || n < this.min || n > this.max) {
      throw new BadRequestException(`${this.name} must be an integer between ${this.min} and ${this.max}`);
    }
    return n;
  }
}

/** An optional platform name, case-insensitive, returned lowercased. */
@Injectable()
export class OptionalPlatformPipe implements PipeTransform<unknown, PlatformType | undefined> {
  constructor(private readonly required = false) {}

  transform(value: unknown): PlatformType | undefined {
    if (value === undefined || value === null || value === '') {
      if (this.required) throw new BadRequestException('platform is required');
      return undefined;
    }
    const lower = typeof value === 'string' ? value.toLowerCase() : '';
    if (!(Object.values(PlatformType) as string[]).includes(lower)) {
      throw new BadRequestException(`platform must be one of: ${Object.values(PlatformType).join(', ')}`);
    }
    return lower as PlatformType;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An optional UUID in a query string. Absent or empty (`?clientId=`) stays absent;
 * anything else must be a UUID.
 */
@Injectable()
export class OptionalUuidPipe implements PipeTransform<unknown, string | undefined> {
  transform(value: unknown, metadata?: { data?: string }): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      throw new BadRequestException(`${metadata?.data || 'id'} must be a UUID`);
    }
    return value;
  }
}

/**
 * An optional integer query parameter, read straight from the request.
 *
 * A custom decorator rather than a pipe on @Query: the global ValidationPipe turns a
 * missing `number` query into NaN before any param pipe sees it, which made "absent"
 * and "garbage" indistinguishable. Custom decorators are not run through it.
 * Out-of-range values are a 400, unless `clamp` is set, in which case values above
 * max are lowered to max (negative/garbage is still a 400).
 */
export const QueryInt = createParamDecorator(
  (opts: { name: string; min: number; max: number; clamp?: boolean }, ctx: ExecutionContext) => {
    const raw = ctx.switchToHttp().getRequest().query?.[opts.name];
    if (raw === undefined || raw === null || raw === '') return undefined;
    const n = typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < opts.min) {
      throw new BadRequestException(`${opts.name} must be an integer between ${opts.min} and ${opts.max}`);
    }
    if (n > opts.max) {
      if (opts.clamp) return opts.max;
      throw new BadRequestException(`${opts.name} must be an integer between ${opts.min} and ${opts.max}`);
    }
    return n;
  },
);
