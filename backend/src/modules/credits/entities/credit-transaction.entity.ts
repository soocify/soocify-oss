/**
 * Why credits would be spent. The self-hosted edition keeps no credit ledger;
 * the reasons are kept so callers still describe what they are doing.
 */
export enum TransactionReason {
  POST_CREATED = 'post_created',
  MEDIA_UPLOAD = 'media_upload',
  API_CALL = 'api_call',
  AI_GENERATION = 'ai_generation',
  MANUAL_ADJUSTMENT = 'manual_adjustment',
  REFUND = 'refund',
  EMAIL_SENT = 'email_sent',
}
