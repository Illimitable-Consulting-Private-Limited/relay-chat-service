// Relay Client SDK — TypeScript Definitions
// Covers RelayClient, RelayChannel, and RelayGroupChannel.

// ─── Data models ──────────────────────────────────────────────────────────────

export interface Attachment {
  url:       string;
  key?:      string;
  name?:     string;
  size?:     number;
  mimeType?: string;
}

export interface ReplyToSnapshot {
  messageId: string;
  senderId:  string;
  text:      string;
}

export interface ForwardedFrom {
  messageId:      string;
  conversationId: string;
  senderId:       string;
}

export interface Reaction {
  emoji:  string;
  userId: string;
}

export interface ReactionGroup {
  emoji:   string;
  count:   number;
  userIds: string[];
}

export interface EditRecord {
  text:     string;
  editedAt: string;
}

export interface LinkPreview {
  url:          string;
  title?:       string;
  description?: string;
  imageUrl?:    string;
}

export interface Message {
  _id:            string;
  tenantId:       string;
  conversationId: string;
  senderId:       string;
  text?:          string | null;
  attachments:    Attachment[];
  replyTo?:       ReplyToSnapshot | null;
  mentions:       string[];
  forwardedFrom?: ForwardedFrom | null;
  linkPreviews:   LinkPreview[];
  readBy:         string[];
  reactions:      Reaction[];
  edits:          EditRecord[];
  deleted:        boolean;
  editedAt?:      string | null;
  createdAt:      string;
  updatedAt:      string;
}

export interface Conversation {
  _id:          string;
  tenantId:     string;
  participants: string[];
  lastMessage?: Message | null;
  createdAt:    string;
  updatedAt:    string;
}

export interface Group {
  _id:       string;
  name:      string;
  members:   string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id:    string;
  name:  string;
}

// ─── Event payloads ───────────────────────────────────────────────────────────

export interface MessageNewEvent       { message: Message; }
export interface MessageUpdatedEvent   { message: Message; }
export interface MessageDeletedEvent   { messageId: string; conversationId: string; }
export interface MessageReadEvent      { conversationId: string; userId: string; messageIds: string[]; readAt: string; }
export interface MessagesCatchupEvent  { messages: Message[]; hasMore: boolean; }
export interface MessageReactionEvent  {
  conversationId: string;
  messageId:      string;
  emoji:          string;
  userId:         string;
  action:         'add' | 'remove';
  reactions:      ReactionGroup[];
}
export interface TypingEvent           { userId: string; }
export interface PresenceUpdateEvent   { userId: string; online: boolean; }
export interface PresenceSnapshotEvent { presenceMap: Record<string, boolean>; }
export interface MentionReceivedEvent  { conversationId: string; messageId: string; fromUserId: string; }
export interface ConnectionChangedEvent { online: boolean; }
export interface SocketErrorEvent      { event: string; code: string; message: string; }
export interface MemberEvent                { userIds: string[]; members: string[]; }
export interface UnreadUpdateEvent          { conversationId: string; count: number; }
export interface UserPresenceChangedEvent   { userId: string; online: boolean; }
export interface UserStatusChangedEvent     { userId: string; status: 'online' | 'busy' | 'away'; }

// ─── Channel event maps ───────────────────────────────────────────────────────

export interface ChannelEventMap {
  'message.new':        MessageNewEvent;
  'message.updated':    MessageUpdatedEvent;
  'message.deleted':    MessageDeletedEvent;
  'message.read':       MessageReadEvent;
  'message.reaction':   MessageReactionEvent;
  'messages.catchup':   MessagesCatchupEvent;
  'typing.start':       TypingEvent;
  'typing.stop':        TypingEvent;
  'presence.update':    PresenceUpdateEvent;
  'presence.snapshot':  PresenceSnapshotEvent;
  'mention.received':   MentionReceivedEvent;
  'connection.changed': ConnectionChangedEvent;
  'error':              SocketErrorEvent;
}

export interface GroupChannelEventMap extends ChannelEventMap {
  'member.added':   MemberEvent;
  'member.removed': MemberEvent;
}

export interface ClientEventMap {
  'unread.update':         UnreadUpdateEvent;
  'mention.received':      MentionReceivedEvent;
  'user.presence.changed': UserPresenceChangedEvent;
  'user.status.changed':   UserStatusChangedEvent;
}

// ─── Method argument types ────────────────────────────────────────────────────

export interface SendMessageOptions {
  text?:        string;
  attachments?: Attachment[];
  replyTo?:     { messageId: string };
  mentions?:    string[];
}

export interface GetHistoryOptions {
  before?: string;
  limit?:  number;
}

export interface UploadFileMeta {
  name?:     string;
  mimeType?: string;
}

// ─── Return types ─────────────────────────────────────────────────────────────

export interface HistoryResult {
  messages:   Message[];
  nextCursor: string | null;
}

export interface WatchResult extends HistoryResult {
  conversation: Conversation;
}

export interface GroupWatchResult extends HistoryResult {
  group: Group;
}

export interface UploadResult {
  attachment: Attachment;
}

export interface UnreadCountsResult {
  unread:        Record<string, number>;
  total:         number;
  mentions:      Record<string, number>;
  totalMentions: number;
}

export interface GetConversationsOptions {
  limit?:  number;
  before?: string;
}

export interface ConversationsResult {
  conversations: Conversation[];
  nextCursor:    string | null;
  presenceMap:   Record<string, boolean>;
  statusMap:     Record<string, 'online' | 'busy' | 'away'>;
}

export interface GetPresenceResult {
  presenceMap: Record<string, boolean>;
  statusMap:   Record<string, 'online' | 'busy' | 'away'>;
}

// ─── RelayChannel ─────────────────────────────────────────────────────────────

export declare class RelayChannel {
  readonly _conversationId: string | null;

  on<K extends keyof ChannelEventMap>(
    event: K,
    handler: (payload: ChannelEventMap[K]) => void,
  ): this;

  off<K extends keyof ChannelEventMap>(
    event: K,
    handler: (payload: ChannelEventMap[K]) => void,
  ): this;

  watch():                                             Promise<WatchResult>;
  getHistory(opts?: GetHistoryOptions):                Promise<HistoryResult>;
  sendMessage(opts: SendMessageOptions):               Promise<void>;
  uploadFile(file: Blob | File | Buffer, meta?: UploadFileMeta): Promise<UploadResult>;
  editMessage(opts: { messageId: string; text: string }):        Promise<{ message: Message }>;
  deleteMessage(opts: { messageId: string }):                    Promise<{ deleted: true; messageId: string }>;
  reactToMessage(opts: { messageId: string; emoji: string }):    Promise<{ message: Message }>;
  forwardMessage(opts: { messageId: string; toConversationId: string }): Promise<{ message: Message }>;
  markRead():    void;
  startTyping(): void;
  stopTyping():  void;
  leave():       void;
}

// ─── RelayGroupChannel ────────────────────────────────────────────────────────

export declare class RelayGroupChannel {
  readonly _conversationId: string | null;

  on<K extends keyof GroupChannelEventMap>(
    event: K,
    handler: (payload: GroupChannelEventMap[K]) => void,
  ): this;

  off<K extends keyof GroupChannelEventMap>(
    event: K,
    handler: (payload: GroupChannelEventMap[K]) => void,
  ): this;

  watch():                                             Promise<GroupWatchResult>;
  getHistory(opts?: GetHistoryOptions):                Promise<HistoryResult>;
  sendMessage(opts: SendMessageOptions):               Promise<void>;
  uploadFile(file: Blob | File | Buffer, meta?: UploadFileMeta): Promise<UploadResult>;
  editMessage(opts: { messageId: string; text: string }):        Promise<{ message: Message }>;
  deleteMessage(opts: { messageId: string }):                    Promise<{ deleted: true; messageId: string }>;
  reactToMessage(opts: { messageId: string; emoji: string }):    Promise<{ message: Message }>;
  forwardMessage(opts: { messageId: string; toConversationId: string }): Promise<{ message: Message }>;
  addMembers(memberIds: string[]):    Promise<void>;
  removeMembers(memberIds: string[]): Promise<void>;
  markRead():    void;
  startTyping(): void;
  stopTyping():  void;
  leave():       void;
}

// ─── RelayClient ──────────────────────────────────────────────────────────────

export declare class RelayClient {
  readonly _user:      User | null;
  readonly _token:     string | null;
  readonly _connected: boolean;

  static getInstance(baseUrl: string, apiKey: string): RelayClient;

  connectUser(
    user: User,
    tokenOrProvider: string | (() => Promise<string>),
  ): Promise<void>;

  disconnectUser(): Promise<void>;

  on<K extends keyof ClientEventMap>(
    event: K,
    handler: (payload: ClientEventMap[K]) => void,
  ): this;

  off<K extends keyof ClientEventMap>(
    event: K,
    handler: (payload: ClientEventMap[K]) => void,
  ): this;

  channel(opts: { members: [string, string] }): RelayChannel;

  groupChannel(opts: { name: string; members: string[] }): RelayGroupChannel;

  getConversations(opts?: GetConversationsOptions):              Promise<ConversationsResult>;
  getUserPresence(userIds: string[]):                            Promise<GetPresenceResult>;
  setStatus(status: 'online' | 'busy' | 'away'):                Promise<{ status: string }>;
  getUnreadCounts():                                             Promise<UnreadCountsResult>;
}

// ─── Default export (CommonJS interop) ───────────────────────────────────────

export default RelayClient;
