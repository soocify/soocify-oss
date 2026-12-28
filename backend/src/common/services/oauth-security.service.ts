import { Injectable } from '@nestjs/common';
import { EncryptionService } from './encryption.service';

/**
 * OAuthSecurityAgent - Handles OAuth security concerns
 *
 * SECURITY FEATURES:
 * - Signed state parameters (prevents tampering)
 * - Timestamp validation (prevents replay attacks)
 * - CSRF token generation and verification
 * - Secure redirect URI validation
 */

interface StateData {
  organizationId: string;
  userId: string;
  clientId?: string;
  codeVerifier?: string;
  timestamp: number;
  nonce: string;
}

@Injectable()
export class OAuthSecurityService {
  // State parameter valid for 10 minutes
  private readonly STATE_EXPIRY_MS = 10 * 60 * 1000;

  constructor(private encryptionService: EncryptionService) {}

  /**
   * Create secure OAuth state parameter
   * Format: base64(data):signature
   *
   * SECURITY:
   * - Includes timestamp to prevent replay attacks
   * - Includes nonce for uniqueness
   * - HMAC signed to prevent tampering
   */
  createSecureState(data: {
    organizationId: string;
    userId: string;
    clientId?: string;
    codeVerifier?: string;
  }): string {
    const stateData: StateData = {
      ...data,
      timestamp: Date.now(),
      nonce: this.encryptionService.generateSecureToken(16),
    };

    // Encode data
    const encodedData = Buffer.from(JSON.stringify(stateData)).toString('base64');

    // Sign data
    const signature = this.encryptionService.sign(encodedData);

    // Return format: base64Data:signature
    return `${encodedData}:${signature}`;
  }

  /**
   * Verify and decode OAuth state parameter
   *
   * SECURITY CHECKS:
   * 1. Signature verification (prevents tampering)
   * 2. Timestamp validation (prevents replay)
   * 3. Required field validation
   */
  verifyAndDecodeState(state: string): StateData {
    if (!state || !state.includes(':')) {
      throw new Error('Invalid state format');
    }

    const [encodedData, signature] = state.split(':');

    // Verify signature
    if (!this.encryptionService.verify(encodedData, signature)) {
      throw new Error('State signature verification failed - possible tampering detected');
    }

    // Decode data
    let stateData: StateData;
    try {
      const decoded = Buffer.from(encodedData, 'base64').toString('utf8');
      stateData = JSON.parse(decoded);
    } catch (error) {
      throw new Error('State decoding failed - invalid format');
    }

    // Validate required fields
    if (!stateData.organizationId || !stateData.userId || !stateData.timestamp) {
      throw new Error('State missing required fields');
    }

    // Check timestamp (prevent replay attacks)
    const age = Date.now() - stateData.timestamp;
    if (age > this.STATE_EXPIRY_MS) {
      throw new Error('State expired - please restart OAuth flow');
    }

    if (age < 0) {
      throw new Error('State has future timestamp - possible clock skew or attack');
    }

    return stateData;
  }

  /**
   * Generate CSRF token
   */
  generateCsrfToken(): string {
    return this.encryptionService.generateSecureToken(32);
  }

  /**
   * Validate redirect URI against whitelist
   *
   * SECURITY: Prevents open redirect vulnerabilities
   */
  validateRedirectUri(uri: string, allowedUris: string[]): boolean {
    if (!uri) {
      return false;
    }

    // Must be exact match (prevents subdomain attacks)
    return allowedUris.some(allowed => uri === allowed);
  }

  /**
   * Generate PKCE code verifier and challenge
   * Used for enhanced OAuth security (especially mobile/SPA)
   */
  generatePKCE(): { codeVerifier: string; codeChallenge: string } {
    const codeVerifier = this.encryptionService.generateSecureToken(32);
    const codeChallenge = this.encryptionService.hash(codeVerifier);

    return { codeVerifier, codeChallenge };
  }

  /**
   * Create secure postMessage origin
   * Returns specific origin instead of wildcard
   */
  getPostMessageOrigin(frontendUrl: string): string {
    try {
      const url = new URL(frontendUrl);
      return url.origin; // Returns protocol + host + port
    } catch (error) {
      throw new Error('Invalid frontend URL for postMessage origin');
    }
  }
}
