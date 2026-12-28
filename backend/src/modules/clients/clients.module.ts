import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsService } from './clients.service';
import { ClientsController } from './clients.controller';
import { Client } from './entities/client.entity';
import { ClientBilling } from './entities/client-billing.entity';
import { ClientInvoice, ClientInvoiceItem } from './entities/client-invoice.entity';
import { ClientBillingService } from './client-billing.service';
import { ClientBillingController, InvoicesController } from './client-billing.controller';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { User } from '../users/entities/user.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Client, ClientBilling, ClientInvoice, ClientInvoiceItem, User]),
    SubscriptionsModule,
  ],
  controllers: [ClientsController, ClientBillingController, InvoicesController],
  providers: [ClientsService, ClientBillingService],
  exports: [ClientsService, ClientBillingService],
})
export class ClientsModule {}
