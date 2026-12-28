import { Entity, Column } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A reusable recipe for what one kind of post looks like.
 *
 * The brand profile says how the organization *sounds*; nothing said how it
 * *looks*, so every generated image was a fresh guess and no two carried the
 * same identity. A template is the missing half: the visual treatment, the
 * palette, the caption shape and the hashtags that make a run of posts read as
 * one brand rather than as a series of unrelated stock photos.
 *
 * Per kind of post rather than one per brand — an offer announcement and a
 * customer testimonial share a palette but not a composition, and collapsing
 * them into a single template makes both worse.
 */
@Entity('ai_post_templates')
export class AiPostTemplate extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** "Venue offer", "Booking reminder" — how a person picks it from a list. */
  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  // ---- how the image looks --------------------------------------------------

  /** photographic | illustration | flat-graphic | 3d-render | minimal | collage */
  @Column({ type: 'varchar', length: 32, default: 'photographic', name: 'visual_style' })
  visualStyle: string;

  /** "Subject left of centre, clear space top-right for a headline." */
  @Column({ type: 'text', nullable: true })
  composition: string | null;

  /** "Warm golden hour, celebratory, unhurried." */
  @Column({ type: 'text', nullable: true })
  mood: string | null;

  /**
   * How strictly the brand palette binds.
   *
   * `brand` holds the image to the brand colours, `accent` lets them appear as
   * highlights against a natural scene, and `free` ignores them — which is the
   * right answer for a photograph of a real place.
   */
  @Column({ type: 'varchar', length: 16, default: 'accent', name: 'palette_mode' })
  paletteMode: string;

  /** Hex colours used instead of the organization's branding row, if set. */
  @Column({ type: 'jsonb', default: [] })
  palette: string[];

  /** What is actually in the frame, when the template implies a subject. */
  @Column({ type: 'text', nullable: true, name: 'subject_guidance' })
  subjectGuidance: string | null;

  /** Things to keep out: "no crowds, no plastic chairs, no harsh flash". */
  @Column({ type: 'text', nullable: true, name: 'negative_prompt' })
  negativePrompt: string | null;

  /**
   * Whether words may appear in the image at all.
   *
   * Off by default and deliberately so: image models still misspell, and a
   * misspelt headline is worse than none. A brand whose posts genuinely carry
   * a headline can turn it on per template.
   */
  @Column({ type: 'boolean', default: false, name: 'allow_text' })
  allowText: boolean;

  /** What that text should say, and how it should sit, when allowed. */
  @Column({ type: 'text', nullable: true, name: 'text_guidance' })
  textGuidance: string | null;

  @Column({ type: 'varchar', length: 20, default: '1024x1024' })
  size: string;

  /** Existing posts that show what this template is meant to look like. */
  @Column({ type: 'jsonb', default: [], name: 'reference_image_urls' })
  referenceImageUrls: string[];

  // ---- how the caption reads ------------------------------------------------

  /** The caption's shape — a hook line, the detail, then the call to action. */
  @Column({ type: 'text', nullable: true, name: 'caption_template' })
  captionTemplate: string | null;

  @Column({ type: 'jsonb', default: [] })
  hashtags: string[];

  /** Overrides the profile's usual call to action for this kind of post. */
  @Column({ type: 'varchar', length: 200, nullable: true, name: 'cta_override' })
  ctaOverride: string | null;

  /** Applied when a generation names no template. At most one per org. */
  @Column({ type: 'boolean', default: false, name: 'is_default' })
  isDefault: boolean;
}
