import { DataSource } from 'typeorm';
import {
  LegalDocument,
  DocumentType,
} from '../../modules/platform/entities/legal-document.entity';
import {
  PRIVACY_POLICY_HTML,
  PRIVACY_POLICY_VERSION,
  TERMS_HTML,
  TERMS_VERSION,
} from './legal-documents.content';

/**
 * Seed the platform's legal documents.
 *
 * The /privacy and /terms pages render whatever this table holds; with no row they show
 * "not available at this time", which is what an API reviewer would have found. Existing
 * documents are left alone — once a super admin edits one from the platform admin UI,
 * re-running the seed must not overwrite their wording.
 */
export async function seedLegalDocuments(dataSource: DataSource) {
  const repository = dataSource.getRepository(LegalDocument);

  const documents = [
    {
      type: DocumentType.PRIVACY_POLICY,
      content: PRIVACY_POLICY_HTML,
      version: PRIVACY_POLICY_VERSION,
      label: 'Privacy Policy',
    },
    {
      type: DocumentType.TERMS_AND_CONDITIONS,
      content: TERMS_HTML,
      version: TERMS_VERSION,
      label: 'Terms and Conditions',
    },
  ];

  for (const document of documents) {
    const existing = await repository.findOne({ where: { type: document.type } });

    if (existing) {
      console.log(
        `  • ${document.label} already exists (version ${existing.version}) — left unchanged`,
      );
      continue;
    }

    await repository.save(
      repository.create({
        type: document.type,
        content: document.content,
        version: document.version,
        isActive: true,
        effectiveDate: new Date(),
      }),
    );

    console.log(`  ✓ Created ${document.label} v${document.version}`);
  }

  console.log('✅ Legal documents seeded');
}

// If running directly as a script
if (require.main === module) {
  (async () => {
    const AppDataSource = (await import('../data-source')).default;

    if (!AppDataSource.isInitialized) {
      await AppDataSource.initialize();
    }

    await seedLegalDocuments(AppDataSource);
    await AppDataSource.destroy();
    process.exit(0);
  })();
}
