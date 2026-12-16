export interface MessageMedia {
  type: 'image' | 'audio' | 'document' | 'video';
  mimeType: string;
  dataBase64: string;
  fileName?: string;
  isViewOnce?: boolean;
}

/**
 * Standard incoming message representation across all transports
 */
export interface IncomingMessage {
  id: string;                    // Unique message ID (e.g. wamid.xxx or console-uuid)
  senderId: string;              // Student WhatsApp number or console ID
  senderPhone?: string;          // Normalized phone digits when resolved from JID / senderPn / lidMapping
  senderName?: string;           // Push name / nickname if available
  chatId: string;                // Group JID or 1-to-1 conversation JID
  isGroup: boolean;              // True if originating from a group
  content: string;               // Clean text of the message
  rawTimestamp: number;          // Epoch timestamp in milliseconds
  isMentioned: boolean;          // True if the bot was explicitly @mentioned
  isFromMe?: boolean;            // True if sent directly from the connected host WhatsApp account
  replyToMessageId?: string;     // If message is a quoted reply
  quotedMessageId?: string;      // ID of the message quoted by this message (if any)
  quotedParticipant?: string;    // Sender of the message quoted by this message (if any)
  quotedText?: string;           // Text/caption of the quoted message (if available)
  isStoryReply?: boolean;        // True if message is a reply to a WhatsApp status/story
  isSticker?: boolean;           // True if message is a WhatsApp sticker (never reply with text)
  mentionedJids?: string[];      // JIDs of participants @mentioned in this message
  groupMentions?: string[];      // Native WhatsApp group/everyone mentions metadata (if any)
  isMassMention?: boolean;       // True if message used @all / @everyone / @dhammaan / mass-tag (stay silent)
  isDirectPersonalTag?: boolean; // True if bot's own number/LID was directly tagged/mentioned in a group (stealth human mode)
  isReplyingToEditedPhoto?: boolean; // True if message directly quotes/replies to a photo edited by this bot
  isBotPeer?: boolean;           // True if message originated from another CARDOSO/AI bot peer in natural bot-chat mode
  peerSpeaker?: 'safa' | 'mohamed';       // Decoded peer speaker persona from invisible mark before stripping
  peerDiinRole?: 'macallin' | 'arday';    // Decoded peer Islamic study role from invisible mark before stripping
  hadCardosoPeerMark?: boolean;           // True if raw message carried an invisible CARDOSO peer signature
  media?: MessageMedia;          // Attached image, audio voice note, or PDF document
}

/**
 * Standard outgoing message options
 */
export interface OutgoingMessageOptions {
  replyToMessageId?: string;
  isEphemeral?: boolean;
  mentions?: string[];          // Participants to explicitly @mention/tag in the message
}

export interface OutgoingMedia {
  type: 'image' | 'audio' | 'document' | 'video';
  dataBuffer: Buffer;
  mimeType: string;
  caption?: string;
  ptt?: boolean; // When true, rendered as authentic WhatsApp Voice Note
  seconds?: number; // Exact audio duration in seconds for playable WhatsApp PTT Voice Note
  waveform?: Uint8Array; // 64-byte speech waveform for WhatsApp Voice Note player
  fileName?: string;
}

/**
 * Pluggable Messaging Transport Interface.
 * Decouples WhatsApp from AI and Student Advisor modules.
 */
export interface IMessagingTransport {
  readonly name: string;
  readonly isConnected: boolean;

  /**
   * Initializes and starts the transport connection
   */
  start(): Promise<void>;

  /**
   * Gracefully stops the transport
   */
  stop(): Promise<void>;

  /**
   * Sends a text message to a specific chat (1-to-1 or group)
   */
  sendMessage(chatId: string, text: string, options?: OutgoingMessageOptions): Promise<boolean>;

  /**
   * Sends a media message (image, voice note audio) to a specific chat
   */
  sendMedia?(chatId: string, media: OutgoingMedia, options?: OutgoingMessageOptions): Promise<boolean>;

  /**
   * Posts a status/story update to WhatsApp (status@broadcast)
   */
  postStatus?(content: { text?: string; media?: OutgoingMedia; backgroundColor?: string; font?: number }): Promise<boolean>;

  /**
   * Deletes a message for everyone (revoke)
   */
  deleteMessage?(chatId: string, messageId: string, participant?: string): Promise<boolean>;

  /**
   * Reacts to a message with an emoji
   */
  reactToMessage?(chatId: string, messageId: string, emoji: string, participant?: string): Promise<boolean>;

  /**
   * Sends a native WhatsApp Contact Card (vCard) with one-click [Save Contact] button
   */
  sendContactCard?(chatId: string, name: string, phoneNumber: string): Promise<boolean>;

  /**
   * Returns underlying socket or client instance if supported
   */
  getSocket?(): any;

  /**
   * Returns connected bot WhatsApp phone digits if supported
   */
  getBotNumber?(): string | null;

  /**
   * Returns connected bot WhatsApp LID digits if supported
   */
  getBotLid?(): string | null;

  /**
   * Returns cached live WhatsApp group metadata (subject, participants, admins, description) if supported
   */
  getCachedGroupMetadata?(jid: string): Promise<any | undefined>;

  /**
   * Registers a callback for incoming messages
   */
  onMessage(handler: (message: IncomingMessage) => Promise<void>): void;

  /**
   * Optional callback fired when a user is actively typing (`composing`) in a chat
   */
  onUserTyping?(handler: (chatId: string, senderId: string) => void): void;

  /**
   * Returns current transport connection and operational status
   */
  getStatus(): {
    name: string;
    connected: boolean;
    activeChats: number;
    lastActivity: number | null;
  };
}

