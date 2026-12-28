/** Emitted by InboxService when new inbound messages are stored. */
export const INBOX_INBOUND_EVENT = 'inbox.inbound';

export interface InboxInboundEvent {
  organizationId: string;
  threadId: string;
  /**
   * Old messages brought in by a history import. Never answered by the AI and never
   * run through lead workflows; leads are still captured from them.
   */
  historical?: boolean;
}

/** Emitted when a reply goes out from Soocify: by a person, the AI auto-reply, or an email to a lead. */
export const INBOX_OUTBOUND_EVENT = 'inbox.outbound';

export interface InboxOutboundEvent {
  organizationId: string;
  threadId: string | null;
  /** Set when the message was sent to a lead (emails started from a lead). */
  leadId?: string | null;
}
