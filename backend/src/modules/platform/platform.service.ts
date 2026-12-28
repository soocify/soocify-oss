import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LegalDocument, DocumentType } from './entities/legal-document.entity';

@Injectable()
export class PlatformService {
  constructor(
    @InjectRepository(LegalDocument)
    private legalDocumentRepository: Repository<LegalDocument>,
  ) {}

  async getLegalDocument(type: DocumentType): Promise<LegalDocument> {
    const document = await this.legalDocumentRepository.findOne({
      where: { type, isActive: true },
    });

    if (!document) {
      throw new NotFoundException(`${type} document not found`);
    }

    return document;
  }

  async getAllLegalDocuments(): Promise<LegalDocument[]> {
    return this.legalDocumentRepository.find({
      where: { isActive: true },
      order: { updatedAt: 'DESC' },
    });
  }

  async createOrUpdateLegalDocument(
    type: DocumentType,
    content: string,
    version: string,
    updatedBy: string,
    effectiveDate?: Date,
  ): Promise<LegalDocument> {
    // Check if document exists
    const existing = await this.legalDocumentRepository.findOne({
      where: { type },
    });

    if (existing) {
      // Update existing
      existing.content = content;
      existing.version = version;
      existing.updatedBy = updatedBy;
      existing.effectiveDate = effectiveDate || new Date();
      existing.isActive = true;

      return this.legalDocumentRepository.save(existing);
    }

    // Create new
    const document = this.legalDocumentRepository.create({
      type,
      content,
      version,
      updatedBy,
      effectiveDate: effectiveDate || new Date(),
      isActive: true,
    });

    return this.legalDocumentRepository.save(document);
  }

  async deleteLegalDocument(type: DocumentType): Promise<void> {
    const document = await this.legalDocumentRepository.findOne({
      where: { type },
    });

    if (!document) {
      throw new NotFoundException(`${type} document not found`);
    }

    // Soft delete by marking as inactive
    document.isActive = false;
    await this.legalDocumentRepository.save(document);
  }
}
