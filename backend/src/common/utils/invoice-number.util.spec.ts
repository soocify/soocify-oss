import { QueryFailedError } from 'typeorm';
import { nextInvoiceSequence, retryOnUniqueViolation } from './invoice-number.util';

const repoWithMax = (max: number | null) => {
  const query: any = {
    select: jest.fn(() => query),
    where: jest.fn(() => query),
    andWhere: jest.fn(() => query),
    getRawOne: jest.fn(async () => ({ max })),
  };
  return { repo: { createQueryBuilder: () => query } as any, query };
};

const uniqueViolation = () =>
  new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate'), { code: '23505' }));

describe('invoice numbering', () => {
  it('continues from the highest number issued, not from a count', async () => {
    // INV-…-0001 and INV-…-0003 exist after 0002 was deleted: a count says 3, the next is 4.
    expect(await nextInvoiceSequence(repoWithMax(3).repo, 'INV-202611-')).toBe(4);
  });

  it('starts at 1 when nothing carries the prefix yet', async () => {
    expect(await nextInvoiceSequence(repoWithMax(null).repo, 'INV-202611-')).toBe(1);
  });

  it('scopes to one organization when asked', async () => {
    const { repo, query } = repoWithMax(7);
    await nextInvoiceSequence(repo, 'INV-202611-', { organizationId: 'org-1' });
    expect(query.andWhere).toHaveBeenCalledWith(expect.any(String), { organizationId: 'org-1' });
  });

  it('retries a clash on the unique number, and nothing else', async () => {
    const attempt = jest.fn().mockRejectedValueOnce(uniqueViolation()).mockResolvedValue('saved');
    await expect(retryOnUniqueViolation(attempt)).resolves.toBe('saved');
    expect(attempt).toHaveBeenCalledTimes(2);

    const other = jest.fn().mockRejectedValue(new Error('connection lost'));
    await expect(retryOnUniqueViolation(other)).rejects.toThrow('connection lost');
    expect(other).toHaveBeenCalledTimes(1);
  });
});
