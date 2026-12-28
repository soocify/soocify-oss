#!/usr/bin/env node
/**
 * Verify the Cloudflare R2 setup before trusting it with a publish.
 *
 * Three things must all be true for a platform to fetch published media, and each fails
 * differently: the API token must be able to write, the bucket must exist, and public
 * access must be bound to R2_PUBLIC_URL. The last one is the quiet failure — uploads
 * succeed, then every platform gets a 403 and reports something vague like
 * "Unable to fetch video file from URL".
 *
 * Usage: node scripts/check-r2.js
 */
require('dotenv').config();

const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} = require('@aws-sdk/client-s3');

const REQUIRED = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'R2_PUBLIC_URL',
];

const ok = (message) => console.log(`  \x1b[32m✓\x1b[0m ${message}`);
const fail = (message, hint) => {
  console.log(`  \x1b[31m✗\x1b[0m ${message}`);
  if (hint) console.log(`    \x1b[2m${hint}\x1b[0m`);
};

async function main() {
  console.log('\nCloudflare R2 check\n');

  const missing = REQUIRED.filter((key) => !(process.env[key] || '').trim());
  if (missing.length) {
    fail(
      `Not configured — missing ${missing.join(', ')}`,
      'All five are required together; media falls back to local disk otherwise.',
    );
    process.exit(1);
  }
  ok('All five variables are set');

  const rawPublicUrl = process.env.R2_PUBLIC_URL.trim().replace(/\/+$/, '');
  const publicUrl = /^https?:\/\//i.test(rawPublicUrl) ? rawPublicUrl : `https://${rawPublicUrl}`;
  if (publicUrl !== rawPublicUrl) {
    ok(`R2_PUBLIC_URL has no scheme; reading it as ${publicUrl}`);
  }
  const bucket = process.env.R2_BUCKET;

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });

  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    ok(`Bucket "${bucket}" is reachable with these credentials`);
  } catch (error) {
    fail(
      `Cannot reach bucket "${bucket}": ${error.name || error.message}`,
      'Check R2_ACCOUNT_ID, the bucket name, and that the API token has Object Read & Write.',
    );
    process.exit(1);
  }

  const key = `images/_r2-check-${Date.now()}.txt`;
  const body = Buffer.from('r2 connectivity check');

  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: 'text/plain',
        ContentDisposition: 'inline',
      }),
    );
    ok('Upload succeeded');
  } catch (error) {
    fail(`Upload failed: ${error.name || error.message}`, 'The API token likely lacks write access.');
    process.exit(1);
  }

  const url = `${publicUrl}/${key}`;
  try {
    const response = await fetch(url);
    if (response.ok) {
      ok(`Public read succeeded — platforms can fetch from ${publicUrl}`);
    } else {
      fail(
        `Public read returned HTTP ${response.status} for ${url}`,
        response.status === 403 || response.status === 401
          ? 'Enable public access on the bucket (R2 > bucket > Settings > Public Development URL, or attach a custom domain).'
          : 'Check that R2_PUBLIC_URL points at this bucket.',
      );
      process.exit(1);
    }
  } catch (error) {
    fail(`Could not fetch ${url}: ${error.message}`, 'Check R2_PUBLIC_URL is the bucket public domain.');
    process.exit(1);
  } finally {
    await client
      .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      .then(() => ok('Cleaned up the test object'))
      .catch(() => fail('Could not delete the test object (harmless, delete it by hand)'));
  }

  console.log('\nR2 is ready. Restart the API to switch media storage over.\n');
}

main().catch((error) => {
  console.error('\nUnexpected failure:', error);
  process.exit(1);
});
