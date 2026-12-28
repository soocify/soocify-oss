import { ObjectLiteral, QueryFailedError, Repository } from 'typeorm';

/**
 * The next sequence for invoice numbers starting with `prefix`: the highest
 * trailing number already issued, plus one.
 *
 * The highest rather than a count, because a count shrinks when an invoice is
 * deleted and hands out a number that is already printed on a sent invoice.
 * `scope` narrows it to one organization where numbering is per organization.
 */
export async function nextInvoiceSequence<T extends ObjectLiteral>(
  repository: Repository<T>,
  prefix: string,
  scope: { organizationId?: string } = {},
): Promise<number> {
  const query = repository
    .createQueryBuilder('invoice')
    .select(`MAX(CAST(SUBSTRING(invoice.invoiceNumber FROM '(\\d+)$') AS INTEGER))`, 'max')
    .where('invoice.invoiceNumber LIKE :like', { like: `${prefix}%` });

  if (scope.organizationId) {
    query.andWhere('invoice.organizationId = :organizationId', {
      organizationId: scope.organizationId,
    });
  }

  const row = await query.getRawOne<{ max: number | null }>();
  return Number(row?.max ?? 0) + 1;
}

/**
 * Run `attempt` again when it trips a unique constraint.
 *
 * Two invoices created at the same moment both read the same highest number;
 * the database's unique constraint lets one through and this sends the other
 * round again to take the next one.
 */
export async function retryOnUniqueViolation<T>(attempt: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (error) {
      const isUniqueViolation =
        error instanceof QueryFailedError && (error as any).driverError?.code === '23505';
      if (!isUniqueViolation || i >= tries) throw error;
    }
  }
}
