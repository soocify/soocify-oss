#!/usr/bin/env node

/**
 * Security Keys Generator
 * Multi-Agent Security System - Quick Setup
 *
 * Generates all required security keys for the security fixes
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

console.log('\n🔐 Multi-Agent Security System - Key Generator\n');
console.log('=' .repeat(60));

// Generate keys
const encryptionKey = crypto.randomBytes(32).toString('hex');
const csrfSecret = crypto.randomBytes(32).toString('hex');
const sessionSecret = crypto.randomBytes(64).toString('hex');

console.log('\n✅ Generated Security Keys:\n');

const envConfig = `
# ==============================================================================
# SECURITY KEYS - Generated on ${new Date().toISOString()}
# ==============================================================================
# CRITICAL: Add these to your .env file
# DO NOT commit these keys to version control!
# ==============================================================================

# Token Encryption (AES-256-GCM)
ENCRYPTION_KEY=${encryptionKey}

# CSRF Protection
CSRF_SECRET=${csrfSecret}

# Session Security
SESSION_SECRET=${sessionSecret}

# Frontend/API URLs (Update for your environment)
FRONTEND_URL=http://localhost:3000
API_URL=http://localhost:3001

# TikTok OAuth Fix (Update for production)
TIKTOK_REDIRECT_URI=http://localhost:3001/api/v1/social-accounts/tiktok/callback

# ==============================================================================
# COPY THE ABOVE TO YOUR .env FILE
# ==============================================================================
`;

console.log(envConfig);

// Optionally save to file
const outputFile = path.join(__dirname, '..', '.env.generated');

try {
  fs.writeFileSync(outputFile, envConfig.trim());
  console.log('=' .repeat(60));
  console.log(`\n✅ Keys saved to: ${outputFile}`);
  console.log('\n📋 Next Steps:');
  console.log('   1. Copy contents from .env.generated to your .env file');
  console.log('   2. Update FRONTEND_URL and API_URL if needed');
  console.log('   3. Update TIKTOK_REDIRECT_URI for production');
  console.log('   4. Delete .env.generated (don\'t commit it!)');
  console.log('   5. Follow SECURITY-FIXES-IMPLEMENTATION-GUIDE.md');
  console.log('\n⚠️  IMPORTANT: Never commit .env files to git!\n');
} catch (error) {
  console.error('\n❌ Could not write to file:', error.message);
  console.log('\n📋 Manually copy the keys above to your .env file\n');
}
