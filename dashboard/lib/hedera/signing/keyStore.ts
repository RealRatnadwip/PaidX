import 'server-only';
import crypto from 'crypto';

export interface EncryptedKeyShare {
  iv: string; // 12-byte hex
  ciphertext: string; // hex
  tag: string; // 16-byte auth tag hex
  algorithm: 'aes-256-gcm';
  version: number;
}

/**
 * AES-256-GCM Keystore for Server Key Shares and Encrypted Delegated Session Keys.
 * Fails closed whenever PAIDX_MPC_SERVER_KEY is missing or insufficiently long.
 */
export class MpcKeyStore {
  private explicitSecret?: string;

  constructor(secretKeyHexOrStr?: string) {
    if (secretKeyHexOrStr !== undefined) {
      if (!secretKeyHexOrStr || secretKeyHexOrStr.trim().length < 16) {
        throw new Error(
          '[MPC Security Error] Explicit MPC encryption key must be at least 16 characters.'
        );
      }
      this.explicitSecret = secretKeyHexOrStr.trim();
    }
  }

  private getEncryptionKey(): Buffer {
    const raw = this.explicitSecret || process.env.PAIDX_MPC_SERVER_KEY?.trim();
    if (!raw) {
      throw new Error(
        '[MPC Configuration Error] PAIDX_MPC_SERVER_KEY is required for MPC share encryption/decryption. Hardcoded fallback keys are prohibited.'
      );
    }
    if (!this.explicitSecret && raw.length < 32) {
      throw new Error(
        '[MPC Configuration Error] PAIDX_MPC_SERVER_KEY must be at least 32 characters.'
      );
    }
    return crypto.createHash('sha256').update(raw).digest();
  }

  /**
   * Encrypts a scalar share or private key using AES-256-GCM with authenticated tag.
   */
  public encryptShare(plaintextHexOrStr: string): EncryptedKeyShare {
    const key = this.getEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let ciphertext = cipher.update(plaintextHexOrStr, 'utf8', 'hex');
    ciphertext += cipher.final('hex');
    const tag = cipher.getAuthTag();

    return {
      iv: iv.toString('hex'),
      ciphertext,
      tag: tag.toString('hex'),
      algorithm: 'aes-256-gcm',
      version: 1,
    };
  }

  /**
   * Decrypts an authenticated AES-256-GCM share. Fails closed on tampering or missing key.
   */
  public decryptShare(encrypted: EncryptedKeyShare): string {
    const key = this.getEncryptionKey();
    const iv = Buffer.from(encrypted.iv, 'hex');
    const tag = Buffer.from(encrypted.tag, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);

    let decrypted = decipher.update(encrypted.ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }
}
