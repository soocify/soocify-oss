import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AiPostTemplate } from './entities/ai-post-template.entity';
import { PostTemplateDto } from './dto/post-template.dto';

/**
 * The templates an organization has, and the rules about which one applies.
 */
@Injectable()
export class PostTemplateService {
  constructor(
    @InjectRepository(AiPostTemplate)
    private readonly templates: Repository<AiPostTemplate>,
  ) {}

  list(organizationId: string): Promise<AiPostTemplate[]> {
    return this.templates.find({
      where: { organizationId },
      order: { isDefault: 'DESC', createdAt: 'DESC' },
    });
  }

  async findOne(organizationId: string, id: string): Promise<AiPostTemplate> {
    const template = await this.templates.findOne({ where: { id, organizationId } });
    if (!template) throw new NotFoundException('Template not found');
    return template;
  }

  /**
   * The template a generation should use when it names none.
   *
   * Returns null rather than inventing one: a brand that has not made a
   * template gets the behaviour it had before templates existed.
   */
  async defaultFor(organizationId: string): Promise<AiPostTemplate | null> {
    return this.templates.findOne({ where: { organizationId, isDefault: true } });
  }

  /** The named template, or the default, or nothing. */
  async resolve(organizationId: string, id?: string | null): Promise<AiPostTemplate | null> {
    if (id) {
      const named = await this.templates.findOne({ where: { id, organizationId } });
      if (named) return named;
    }
    return this.defaultFor(organizationId);
  }

  async create(organizationId: string, dto: PostTemplateDto): Promise<AiPostTemplate> {
    if (dto.isDefault) await this.clearDefault(organizationId);

    return this.templates.save(
      this.templates.create({
        organizationId,
        name: dto.name,
        description: dto.description ?? null,
        visualStyle: dto.visualStyle ?? 'photographic',
        composition: dto.composition ?? null,
        mood: dto.mood ?? null,
        paletteMode: dto.paletteMode ?? 'accent',
        palette: dto.palette ?? [],
        subjectGuidance: dto.subjectGuidance ?? null,
        negativePrompt: dto.negativePrompt ?? null,
        allowText: dto.allowText ?? false,
        textGuidance: dto.textGuidance ?? null,
        size: dto.size ?? '1024x1024',
        referenceImageUrls: dto.referenceImageUrls ?? [],
        captionTemplate: dto.captionTemplate ?? null,
        hashtags: dto.hashtags ?? [],
        ctaOverride: dto.ctaOverride ?? null,
        isDefault: dto.isDefault ?? false,
      }),
    );
  }

  async update(
    organizationId: string,
    id: string,
    dto: PostTemplateDto,
  ): Promise<AiPostTemplate> {
    const template = await this.findOne(organizationId, id);
    // Cleared before this row is written, or the partial unique index rejects
    // the save for colliding with the default it is about to replace.
    if (dto.isDefault && !template.isDefault) await this.clearDefault(organizationId);

    Object.assign(template, dto);
    return this.templates.save(template);
  }

  async remove(organizationId: string, id: string): Promise<{ deleted: true }> {
    const template = await this.findOne(organizationId, id);
    await this.templates.remove(template);
    return { deleted: true };
  }

  private async clearDefault(organizationId: string): Promise<void> {
    await this.templates.update({ organizationId, isDefault: true }, { isDefault: false });
  }
}
