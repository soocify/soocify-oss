import { NotFoundException } from '@nestjs/common';
import { ClientBillingService } from './client-billing.service';
import { InvoiceStatus } from './entities/client-invoice.entity';

// An in-memory stand-in for TypeORM's findOne: matches every key in `where`.
const repo = (rows: any[]) => ({
  findOne: jest.fn(async ({ where }) =>
    rows.find((row) => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null,
  ),
  find: jest.fn(async () => []),
  save: jest.fn(async (row) => row),
  delete: jest.fn(),
});

describe('ClientBillingService organization scoping', () => {
  const invoice = { id: 'inv-1', organizationId: 'org-a', clientId: 'client-a', status: InvoiceStatus.DRAFT, total: 100 };
  let invoices: ReturnType<typeof repo>;
  let service: ClientBillingService;

  beforeEach(() => {
    invoices = repo([{ ...invoice }]);
    service = new ClientBillingService(
      repo([]) as any,
      invoices as any,
      repo([]) as any,
      repo([{ id: 'client-a', organizationId: 'org-a' }]) as any,
      { sendTemplate: jest.fn(async () => true) } as any,
    );
  });

  it('refuses another organization every invoice route', async () => {
    await expect(service.getInvoice('inv-1', 'org-b')).rejects.toThrow(NotFoundException);
    await expect(service.updateInvoice('inv-1', 'org-b', { notes: 'x' })).rejects.toThrow(NotFoundException);
    await expect(service.updateInvoiceStatus('inv-1', 'org-b', InvoiceStatus.PAID)).rejects.toThrow(NotFoundException);
    await expect(service.sendInvoice('inv-1', 'org-b', 'a@b.c')).rejects.toThrow(NotFoundException);
    await expect(service.deleteInvoice('inv-1', 'org-b')).rejects.toThrow(NotFoundException);
    expect(invoices.save).not.toHaveBeenCalled();
    expect(invoices.delete).not.toHaveBeenCalled();
  });

  it("refuses another organization's client", async () => {
    await expect(service.getBillingSettings('client-a', 'org-b')).rejects.toThrow(NotFoundException);
    await expect(service.createOrUpdateBillingSettings('client-a', 'org-b', {})).rejects.toThrow(NotFoundException);
    await expect(service.createInvoice('client-a', 'org-b', { items: [] })).rejects.toThrow(NotFoundException);
  });

  it('updates only the editable fields, even when more are sent', async () => {
    await service.updateInvoice('inv-1', 'org-a', { notes: 'hello', organizationId: 'org-b', total: 0 } as any);
    const saved = invoices.save.mock.calls[0][0];
    expect(saved).toMatchObject({ notes: 'hello', organizationId: 'org-a', total: 100 });
  });
});
