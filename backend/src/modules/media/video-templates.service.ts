import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { VideoTemplate } from './entities/video-template.entity';

/**
 * Saved editor presets, scoped to the organization that made them.
 *
 * Every query filters on organizationId rather than looking a template up by id
 * alone. An id is a guess away from another agency's settings, and "the record
 * exists but is not yours" and "no such record" should be the same answer from
 * the outside.
 */
@Injectable()
export class VideoTemplatesService {
  constructor(
    @InjectRepository(VideoTemplate)
    private readonly repository: Repository<VideoTemplate>,
  ) {}

  list(organizationId: string, clientId?: string) {
    return this.repository.find({
      where: {
        organizationId,
        ...(clientId ? { clientId } : {}),
      },
      order: { createdAt: 'DESC' },
    });
  }

  async get(organizationId: string, id: string) {
    const template = await this.repository.findOne({ where: { id, organizationId } });
    if (!template) throw new NotFoundException('No such template');
    return template;
  }

  create(
    organizationId: string,
    userId: string,
    body: {
      name?: string;
      clientId?: string;
      settings?: Record<string, unknown>;
      previewUrl?: string;
    },
  ) {
    const name = body.name?.trim();
    if (!name) throw new BadRequestException('Give the template a name.');

    return this.repository.save(
      this.repository.create({
        organizationId,
        createdBy: userId,
        name,
        clientId: body.clientId || null,
        settings: body.settings || {},
        previewUrl: body.previewUrl || null,
      }),
    );
  }

  async update(
    organizationId: string,
    id: string,
    body: { name?: string; settings?: Record<string, unknown>; previewUrl?: string },
  ) {
    const template = await this.get(organizationId, id);

    if (body.name !== undefined) template.name = body.name.trim() || template.name;
    // Replaced rather than merged: a control that was turned off is absent from
    // the new settings, and merging would quietly leave it on.
    if (body.settings !== undefined) template.settings = body.settings;
    if (body.previewUrl !== undefined) template.previewUrl = body.previewUrl;

    return this.repository.save(template);
  }

  async remove(organizationId: string, id: string) {
    const template = await this.get(organizationId, id);
    await this.repository.remove(template);
    return { success: true };
  }
}
