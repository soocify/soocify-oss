import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClientBilling, BillingCycle, BillingStatus } from './entities/client-billing.entity';
import { ClientInvoice, ClientInvoiceItem, InvoiceStatus } from './entities/client-invoice.entity';
import { Client } from './entities/client.entity';
import { MailService } from '../mail/mail.service';
import { nextInvoiceSequence, retryOnUniqueViolation } from '../../common/utils/invoice-number.util';

@Injectable()
export class ClientBillingService {
  constructor(
    @InjectRepository(ClientBilling)
    private billingRepository: Repository<ClientBilling>,
    @InjectRepository(ClientInvoice)
    private invoiceRepository: Repository<ClientInvoice>,
    @InjectRepository(ClientInvoiceItem)
    private invoiceItemRepository: Repository<ClientInvoiceItem>,
    @InjectRepository(Client)
    private clientRepository: Repository<Client>,
    private mailService: MailService,
  ) {}

  // ============ BILLING SETTINGS ============

  async getBillingSettings(clientId: string, organizationId: string): Promise<ClientBilling | null> {
    await this.getClient(clientId, organizationId);
    return this.billingRepository.findOne({
      where: { clientId },
      relations: ['client'],
    });
  }

  async createOrUpdateBillingSettings(
    clientId: string,
    organizationId: string,
    data: Partial<ClientBilling>,
  ): Promise<ClientBilling> {
    await this.getClient(clientId, organizationId);

    let billing = await this.billingRepository.findOne({ where: { clientId } });

    if (billing) {
      // Update existing
      Object.assign(billing, data);
      return this.billingRepository.save(billing);
    } else {
      // Create new
      billing = this.billingRepository.create({
        clientId,
        ...data,
      });
      return this.billingRepository.save(billing);
    }
  }

  // ============ INVOICES ============

  async getInvoices(
    clientId: string,
    organizationId: string,
    options?: {
      status?: InvoiceStatus;
      startDate?: Date;
      endDate?: Date;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ invoices: ClientInvoice[]; total: number }> {
    const query = this.invoiceRepository.createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('invoice.client', 'client')
      .where('invoice.clientId = :clientId', { clientId })
      .andWhere('invoice.organizationId = :organizationId', { organizationId })
      .orderBy('invoice.createdAt', 'DESC');

    if (options?.status) {
      query.andWhere('invoice.status = :status', { status: options.status });
    }

    if (options?.startDate && options?.endDate) {
      query.andWhere('invoice.issueDate BETWEEN :startDate AND :endDate', {
        startDate: options.startDate,
        endDate: options.endDate,
      });
    }

    const total = await query.getCount();

    if (options?.limit) {
      query.take(options.limit);
    }
    if (options?.offset) {
      query.skip(options.offset);
    }

    const invoices = await query.getMany();

    return { invoices, total };
  }

  async getInvoicesByOrganization(
    organizationId: string,
    options?: {
      status?: InvoiceStatus;
      clientId?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ invoices: ClientInvoice[]; total: number }> {
    const query = this.invoiceRepository.createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('invoice.client', 'client')
      .where('invoice.organizationId = :organizationId', { organizationId })
      .orderBy('invoice.createdAt', 'DESC');

    if (options?.status) {
      query.andWhere('invoice.status = :status', { status: options.status });
    }

    if (options?.clientId) {
      query.andWhere('invoice.clientId = :clientId', { clientId: options.clientId });
    }

    const total = await query.getCount();

    if (options?.limit) {
      query.take(options.limit);
    }
    if (options?.offset) {
      query.skip(options.offset);
    }

    const invoices = await query.getMany();

    return { invoices, total };
  }

  /**
   * Every invoice route resolves its invoice here, so scoping this lookup to the
   * caller's organization is what keeps one agency out of another's invoices. A
   * foreign id answers "not found", the same as one that does not exist.
   */
  async getInvoice(invoiceId: string, organizationId: string): Promise<ClientInvoice> {
    const invoice = await this.invoiceRepository.findOne({
      where: { id: invoiceId, organizationId },
      relations: ['items', 'client', 'organization'],
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    return invoice;
  }

  async createInvoice(
    clientId: string,
    organizationId: string,
    data: {
      items: { description: string; quantity: number; unitPrice: number }[];
      dueDate?: Date;
      notes?: string;
      terms?: string;
      taxRate?: number;
      discountAmount?: number;
      currency?: string;
    },
  ): Promise<ClientInvoice> {
    await this.getClient(clientId, organizationId);

    // Calculate totals
    let subtotal = 0;
    const invoiceItems: Partial<ClientInvoiceItem>[] = data.items.map((item, index) => {
      const amount = item.quantity * item.unitPrice;
      subtotal += amount;
      return {
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        amount,
        sortOrder: index,
      };
    });

    const taxRate = data.taxRate || 0;
    const taxAmount = subtotal * (taxRate / 100);
    const discountAmount = data.discountAmount || 0;
    const total = subtotal + taxAmount - discountAmount;

    // Create invoice
    const invoice = this.invoiceRepository.create({
      clientId,
      organizationId,
      status: InvoiceStatus.DRAFT,
      issueDate: new Date(),
      dueDate: data.dueDate || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // Default 30 days
      subtotal,
      taxRate,
      taxAmount,
      discountAmount,
      total,
      amountDue: total,
      amountPaid: 0,
      currency: data.currency || 'USD',
      notes: data.notes,
      terms: data.terms,
    });

    const savedInvoice = await retryOnUniqueViolation(async () => {
      invoice.invoiceNumber = await this.generateInvoiceNumber(organizationId);
      return this.invoiceRepository.save(invoice);
    });

    // Create invoice items
    for (const item of invoiceItems) {
      const invoiceItem = this.invoiceItemRepository.create({
        ...item,
        invoiceId: savedInvoice.id,
      });
      await this.invoiceItemRepository.save(invoiceItem);
    }

    return this.getInvoice(savedInvoice.id, organizationId);
  }

  /**
   * Only the free-text terms of an invoice are editable here. Amounts, status and
   * ownership are named field by field rather than spread from the request, so
   * nothing the caller adds can reach them.
   */
  async updateInvoice(
    invoiceId: string,
    organizationId: string,
    data: Pick<Partial<ClientInvoice>, 'dueDate' | 'notes' | 'terms' | 'paymentInstructions'>,
  ): Promise<ClientInvoice> {
    const invoice = await this.getInvoice(invoiceId, organizationId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Cannot update a paid invoice');
    }

    if (data.dueDate !== undefined) invoice.dueDate = data.dueDate;
    if (data.notes !== undefined) invoice.notes = data.notes;
    if (data.terms !== undefined) invoice.terms = data.terms;
    if (data.paymentInstructions !== undefined) invoice.paymentInstructions = data.paymentInstructions;
    await this.invoiceRepository.save(invoice);

    return this.getInvoice(invoiceId, organizationId);
  }

  async updateInvoiceStatus(
    invoiceId: string,
    organizationId: string,
    status: InvoiceStatus,
    additionalData?: { paidDate?: Date; paymentMethod?: string; transactionId?: string; amountPaid?: number },
  ): Promise<ClientInvoice> {
    const invoice = await this.getInvoice(invoiceId, organizationId);

    invoice.status = status;

    if (status === InvoiceStatus.PAID) {
      invoice.paidDate = additionalData?.paidDate || new Date();
      if (additionalData?.paymentMethod) {
        invoice.paymentMethod = additionalData.paymentMethod;
      }
      if (additionalData?.transactionId) {
        invoice.transactionId = additionalData.transactionId;
      }
      invoice.amountPaid = invoice.total;
      invoice.amountDue = 0;
    } else if (status === InvoiceStatus.PARTIALLY_PAID && additionalData?.amountPaid) {
      invoice.amountPaid = additionalData.amountPaid;
      invoice.amountDue = invoice.total - additionalData.amountPaid;
    } else if (status === InvoiceStatus.SENT) {
      invoice.sentAt = new Date();
    }

    await this.invoiceRepository.save(invoice);

    return this.getInvoice(invoiceId, organizationId);
  }

  async deleteInvoice(invoiceId: string, organizationId: string): Promise<void> {
    const invoice = await this.getInvoice(invoiceId, organizationId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Cannot delete a paid invoice');
    }

    await this.invoiceRepository.delete(invoiceId);
  }

  /**
   * Email the invoice to the client and record that it went out.
   *
   * The status only moves to SENT if the mail was actually dispatched — an
   * invoice marked "sent" that nobody received is worse than one still marked
   * pending, because no one goes looking for it.
   */
  async sendInvoice(invoiceId: string, organizationId: string, email: string): Promise<ClientInvoice> {
    const invoice = await this.getInvoice(invoiceId, organizationId);

    const money = (value: number | string) => Number(value || 0).toFixed(2);
    const date = (value: Date | null) =>
      value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

    const sent = await this.mailService.sendTemplate({
      // Signed as the agency: their logo and colour on their own invoice.
      organizationId: invoice.organizationId,
      to: email,
      subject: `Invoice ${invoice.invoiceNumber} from ${invoice.organization?.name || 'your agency'}`,
      template: 'client-invoice',
      data: {
        heading: `Invoice ${invoice.invoiceNumber}`,
        preheader: `${invoice.currency} ${money(invoice.total)} due ${date(invoice.dueDate)}`,
        clientName: invoice.client?.name || 'there',
        fromName: invoice.organization?.name || 'your agency',
        invoiceNumber: invoice.invoiceNumber,
        issueDate: date(invoice.issueDate),
        dueDate: date(invoice.dueDate),
        currency: invoice.currency,
        total: money(invoice.total),
        amountDue: money(invoice.amountDue),
        items: (invoice.items || []).map((item) => ({
          description: item.description,
          amount: money(item.amount),
        })),
        notes: invoice.notes,
        paymentInstructions: invoice.paymentInstructions,
      },
    });

    if (!sent) {
      throw new BadRequestException(
        'The invoice could not be emailed. Check the SMTP settings in Platform Admin and try again.',
      );
    }

    invoice.status = InvoiceStatus.SENT;
    invoice.sentAt = new Date();
    invoice.sentToEmail = email;

    await this.invoiceRepository.save(invoice);

    return this.getInvoice(invoiceId, organizationId);
  }

  // ============ HELPERS ============

  /** The client, if it belongs to this organization. Anyone else's is "not found". */
  private async getClient(clientId: string, organizationId: string): Promise<Client> {
    const client = await this.clientRepository.findOne({ where: { id: clientId, organizationId } });
    if (!client) {
      throw new NotFoundException('Client not found');
    }
    return client;
  }

  /** INV-YYYYMM-0001, counting afresh each month within each organization. */
  private async generateInvoiceNumber(organizationId: string): Promise<string> {
    const now = new Date();
    const prefix = `INV-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-`;
    const sequence = await nextInvoiceSequence(this.invoiceRepository, prefix, { organizationId });
    return `${prefix}${String(sequence).padStart(4, '0')}`;
  }

  // Get billing summary for a client
  async getBillingSummary(clientId: string, organizationId: string): Promise<{
    totalInvoiced: number;
    totalPaid: number;
    totalOutstanding: number;
    invoiceCount: number;
    lastInvoiceDate: Date | null;
  }> {
    const invoices = await this.invoiceRepository.find({
      where: { clientId, organizationId },
    });

    const totalInvoiced = invoices.reduce((sum, inv) => sum + Number(inv.total), 0);
    const totalPaid = invoices.reduce((sum, inv) => sum + Number(inv.amountPaid), 0);
    const totalOutstanding = invoices.reduce((sum, inv) => sum + Number(inv.amountDue), 0);

    const lastInvoice = invoices.sort((a, b) =>
      new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime()
    )[0];

    return {
      totalInvoiced,
      totalPaid,
      totalOutstanding,
      invoiceCount: invoices.length,
      lastInvoiceDate: lastInvoice?.issueDate || null,
    };
  }
}
