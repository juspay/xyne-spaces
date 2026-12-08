import { BaseQueryACL, type ACLContext } from './base-acl'
import { getAccessibleTicketIds, getGuestAccessibleChannelIds, isGuestContext } from './tables/channel-access-helper'
import type { Db } from '@/database/db'

type Where = Record<string, unknown>
type Row = Record<string, unknown>

interface Gate {
  /** Rows that belong to a channel the guest has access to. */
  where(guest: GuestAccess): Promise<Where>
  /** Whether a new row belongs to one. Absent: the table's own rule already decides. */
  create?(row: Row, guest: GuestAccess): Promise<boolean>
  /** The table's own rule already decides what a guest reads. */
  writesOnly?: boolean
}

/** The two lookups below, typed narrowly: the client's full types make the compiler give up. */
interface Lookups {
  conversation: { findFirst(args: Where): Promise<{ channelId: string } | null> }
  ticket: { findFirst(args: Where): Promise<{ id: string } | null> }
}

/** What one guest can reach, looked up once per query. */
class GuestAccess {
  private ids?: Promise<string[]>
  private tickets?: Promise<string[]>

  private readonly lookups: Lookups

  constructor(
    readonly ctx: ACLContext,
    private readonly prisma: Db,
  ) {
    this.lookups = prisma as unknown as Lookups
  }

  channelIds(): Promise<string[]> {
    return (this.ids ??= getGuestAccessibleChannelIds(this.prisma, this.ctx.workspaceId, this.ctx.userId))
  }

  ticketIds(): Promise<string[]> {
    return (this.tickets ??= getAccessibleTicketIds(this.prisma, this.ctx.userId, this.ctx))
  }

  async hasChannel(channelId: unknown): Promise<boolean> {
    return (await this.channelIds()).includes(channelId as string)
  }

  async hasConversation(conversationId: unknown): Promise<boolean> {
    if (!conversationId) return false
    const row = await this.lookups.conversation.findFirst({
      where: { conversationId },
      select: { channelId: true },
    })
    return row !== null && this.hasChannel(row.channelId)
  }

  async hasTicket(ticketId: unknown): Promise<boolean> {
    if (!ticketId) return false
    const row = await this.lookups.ticket.findFirst({
      where: { AND: [{ id: ticketId }, await this.ticketWhere()] },
      select: { id: true },
    })
    return row !== null
  }

  /** A desk ticket's own channel and its conversation's can differ; either one will do. */
  async ticketWhere(): Promise<Where> {
    const inChannel = { channelId: { in: await this.channelIds() } }
    return { OR: [inChannel, { conversation: inChannel }] }
  }

  async callWhere(): Promise<Where> {
    const { userId } = this.ctx
    return {
      OR: [
        { channelId: { in: await this.channelIds() } },
        { createdByUserId: userId },
        { participants: { some: { userId } } },
      ],
    }
  }
}

const idOf = (row: Row, column: string, relation: string, key: string): unknown =>
  row[column] ?? (row[relation] as { connect?: Row } | undefined)?.connect?.[key]

const byChannel: Gate = {
  where: async guest => ({ channelId: { in: await guest.channelIds() } }),
  create: (row, guest) => guest.hasChannel(idOf(row, 'channelId', 'channel', 'id')),
}

const byConversation: Gate = {
  where: async guest => ({ conversation: { channelId: { in: await guest.channelIds() } } }),
  create: (row, guest) => guest.hasConversation(idOf(row, 'conversationId', 'conversation', 'conversationId')),
}

const byTicket: Gate = {
  where: async guest => ({ ticket: await guest.ticketWhere() }),
  create: (row, guest) => guest.hasTicket(idOf(row, 'ticketId', 'ticket', 'id')),
}

/** Tables that hold a ticket id but no relation to the ticket. */
const byTicketId: Gate = {
  where: async guest => ({ ticketId: { in: await guest.ticketIds() } }),
  create: (row, guest) => guest.hasTicket(row.ticketId),
}

const byCall: Gate = { where: async guest => ({ call: await guest.callWhere() }) }

const GATES: Readonly<Record<string, Gate>> = {
  appIncomingWebhook: byChannel,
  channelBoardMapping: byChannel,
  channelDailyRecap: byChannel,
  channelParticipant: byChannel,
  channelPublishedTab: byChannel,
  channelRecap: byChannel,
  channelStats: byChannel,
  channelUserStatus: byChannel,
  classificationMapping: byChannel,
  conversation: byChannel,
  conversationLabel: byChannel,
  conversationLabelMapping: byChannel,
  delayedMessage: byChannel,
  deskAutoLabelRuleReference: byChannel,
  draftMessage: byChannel,
  email: byChannel,
  emailChannelPreference: byChannel,
  emailDraft: byChannel,
  executionItem: byChannel,
  link: byChannel,
  messageArtifact: byChannel,
  prThreadLink: byChannel,
  radarPrLink: byChannel,
  // A series someone else organizes can sit in their own DM, so being invited is enough to read it.
  recurringCallSeries: { ...byChannel, writesOnly: true },
  releaseEvent: byChannel,
  scheduledMessage: byChannel,
  sdlcEntityLink: byChannel,
  ticketDescription: byChannel,
  ticketUserMailbox: byChannel,

  conversationParticipant: byConversation,
  message: byConversation,
  // An upload has no conversation until it is sent.
  messageAttachment: {
    where: async guest => ({
      OR: [{ conversationId: null }, await byConversation.where(guest)],
    }),
    create: async (row, guest) =>
      row.conversationId ? guest.hasConversation(row.conversationId) : !row.channelId || guest.hasChannel(row.channelId),
    writesOnly: true,
  },

  ticket: {
    where: guest => guest.ticketWhere(),
    create: byChannel.create!,
  },
  emailRead: byTicket,
  ticketActivity: byTicket,
  ticketAssignment: byTicket,
  ticketEntityMapping: byTicket,
  ticketStageEta: byTicket,
  ticketSubTicketMapping: byTicket,
  ticketTag: byTicket,
  ticketReferenceMapping: {
    where: async guest => ({ sourceTicket: await guest.ticketWhere() }),
    create: (row, guest) => guest.hasTicket(idOf(row, 'sourceTicketId', 'sourceTicket', 'id')),
    writesOnly: true,
  },
  subTicket: {
    where: async guest => {
      const ticket = await guest.ticketWhere()
      return { OR: [{ mappedTicketId: null }, { mappedTicket: ticket }, { ticketMappings: { some: { ticket } } }] }
    },
    create: async (row, guest) => !row.mappedTicketId || guest.hasTicket(row.mappedTicketId),
    writesOnly: true,
  },
  applicationReleaseTicket: byTicketId,
  impact: byTicketId,
  rCA: byTicketId,
  releaseAttribution: byTicketId,
  ticketStageRequest: byTicketId,
  ticketTagMapping: byTicketId,

  callParticipant: { ...byCall, writesOnly: true },
  callRecording: byCall,
}

/**
 * A guest works only in the channels they were given: a public channel is public to the workspace's
 * members, not to its guests. The table's own rule still applies; this narrows it.
 */
class GuestChannelGate extends BaseQueryACL {
  private readonly guest: GuestAccess

  constructor(
    private readonly table: BaseQueryACL,
    private readonly gate: Gate,
    ctx: ACLContext,
    prisma: Db,
  ) {
    super(ctx, prisma)
    this.guest = new GuestAccess(ctx, prisma)
  }

  private async narrow(where: Where | null): Promise<Where> {
    return { AND: [where ?? { workspaceId: this.ctx.workspaceId }, await this.gate.where(this.guest)] }
  }

  override async getWhereClause(queryWhere?: Where): Promise<Where | null> {
    const where = await this.table.getWhereClause(queryWhere)
    return this.gate.writesOnly ? where : this.narrow(where)
  }

  override async getMutateWhere(queryWhere?: Where): Promise<Where | null> {
    return this.narrow(await this.table.getMutateWhere(queryWhere))
  }

  override async canCreate(row: Row): Promise<boolean> {
    if (this.gate.create && !(await this.gate.create(row, this.guest))) return false
    return this.table.canCreate(row)
  }

  override hiddenFields(): string[] {
    return this.table.hiddenFields()
  }
}

export function gateGuestToChannels(model: string, table: BaseQueryACL, ctx: ACLContext, prisma: Db): BaseQueryACL {
  const gate = isGuestContext(ctx) ? GATES[model] : undefined
  return gate ? new GuestChannelGate(table, gate, ctx, prisma) : table
}
