import { DatabaseClient, readReplicaDb } from '../client';
import { Prisma } from '@prisma/client';
import { IST_OFFSET_MS, HOUR_MS } from '@/utils/dateUtils';
import {logger} from '@/utils/logger';
import { CallType, UserType } from '@xyne/shared';
import {
  activeUserCount,
  activeUserCountsByBucket,
  chatAttachmentCount,
  chatAttachmentCountsByBucket,
  filteredMessageStats,
  filteredMessageStatsByBucket,
  type AnalyticsBucket,
  type AnalyticsRange,
} from '@/bypassAcl/analyticsServices';
import {
  countUserCreatedTickets,
  countUserEditedCanvases,
  findCallsWithType,
  findEndedCalls,
  findUserCreatedTicketTimestamps,
  findUserEditedCanvasTimestamps,
} from '@/bypassAcl/workspace/repositories-analytics';

export interface AnalyticsFilters {
  timeRange?: string; // 'today', '7d', '30d', '90d', 'custom'
  workspaceId?: string; // Current workspace scope for analytics queries
  startDate?: string; // ISO date string for custom range start
  endDate?: string; // ISO date string for custom range end
}

// Calls and recordings are the same table, split by callType (HEADLESS = recording)
export interface CallsBreakdown {
  calls: number;      // Regular calls (every callType except HEADLESS)
  recordings: number; // Recordings (HEADLESS)
}

export interface CallsTimeSeriesPoint {
  date: string;
  calls: number;      // Call count for the bucket (recordings excluded)
  recordings: number; // Recording count for the bucket
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/**
 * Quantizes "now" to a whole minute so the ~8 panels of one dashboard resolve and share identical [gte, lte]
 */
function floorToMinute(date: Date): Date {
  return new Date(Math.floor(date.getTime() / MINUTE_MS) * MINUTE_MS);
}

/**
 * Helper method to get date filter SQL condition
 * ALL DATE OPERATIONS USE UTC TO AVOID TIMEZONE ISSUES
 */
export function getDateFilter(filters: AnalyticsFilters): Date | { gte: Date; lte?: Date } {
  const now = floorToMinute(new Date());

  // Handle custom date range
  if (filters.timeRange === 'custom' && filters.startDate) {
    const startDate = new Date(filters.startDate);
    const endDate = filters.endDate ? new Date(filters.endDate) : now;
    return { gte: startDate, lte: endDate };
  }

  // Handle date range in format "YYYY-MM-DD_YYYY-MM-DD" from frontend calendar
  const timeRange = filters.timeRange || '7d';
  if (timeRange.includes('_')) {
    const [startDateStr, endDateStr] = timeRange.split('_');
    const startDate = new Date(startDateStr);
    const endDate = new Date(endDateStr);

    // Set end date to end of day using UTC to include the entire end date
    endDate.setUTCHours(23, 59, 59, 999);

    return { gte: startDate, lte: endDate };
  }

  // Handle preset ranges with proper end dates using UTC
  switch (timeRange) {
    case 'today':
      // Return start of today using UTC to now
      const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      return { gte: startOfToday, lte: now };
      
    case '7d':
      const start7d = new Date(now.getTime() - 7 * 24 * HOUR_MS);
      return { gte: start7d, lte: now };
      
    case '30d':
      const start30d = new Date(now.getTime() - 30 * 24 * HOUR_MS);
      return { gte: start30d, lte: now };
      
    case '90d':
      const start90d = new Date(now.getTime() - 90 * 24 * HOUR_MS);
      return { gte: start90d, lte: now };
      
    default:
      const startDefault = new Date(now.getTime() - 7 * 24 * HOUR_MS);
      return { gte: startDefault, lte: now };
  }
}


export class AnalyticsRepository {
  /**
   * Uses read replica if available, falls back to main database
   */
  private getDbInstance() {
    const replica = readReplicaDb;
    if (replica) {
      logger.info('Using read replica database for analytics queries');
      return replica;
    }
    logger.info('Read replica not available, using main database for analytics queries');
    return DatabaseClient.getInstance();
  }

  /**
   * Centralized helper to fetch and filter valid messages
   * Accepts a Prisma where clause and returns only valid messages
   */
  /**
   * Excluded channel IDs for analytics filtering
   * These channels are excluded from all analytics message queries
   */
  private static readonly EXCLUDED_CHANNEL_IDS = [
    'cmkl0nsjp01vq5n0sczlf058f', 'cmkmh8ksj00fbxkaq0u5u207c',
    'cmkmir9ys03ntskfrt63lrfex', 'cmkmiz3wb03o7skfr6cos6t3b',
    'cmkn23y86008b10br13ngegoq', 'cmkn2ohyc009vjja5vbw9qrg7',
    'cmlpgdr0a09rj11uzf3xql7ad', 'cmkmhn5c803k3skfrc836863n','cmlv7gc0a00mrka9fol3ccjrk'
  ];

  /** The analytics message filter for one window and workspace, as the raw SQL takes it. */
  private messageQuery(dateCondition: { gte?: Date; lte?: Date }, workspaceId: string): { range: AnalyticsRange; workspaceId: string; excludedChannels: readonly string[] } {
    return {
      range: {
        gte: dateCondition.gte ? dateCondition.gte.toISOString() : null,
        lte: dateCondition.lte ? dateCondition.lte.toISOString() : null,
      },
      workspaceId: this.requireWorkspaceId(workspaceId),
      excludedChannels: AnalyticsRepository.EXCLUDED_CHANNEL_IDS,
    };
  }

  private dateConditionOf(filters: AnalyticsFilters): { gte: Date; lte?: Date } {
    const dateFilter = getDateFilter(filters);
    return typeof dateFilter === 'object' && 'gte' in dateFilter ? dateFilter : { gte: dateFilter };
  }

  /** SQL bucketing that matches getBucketKey: IST hours, or IST days. */
  private bucketSpec(groupBy: 'day' | 'hour'): AnalyticsBucket {
    return { offsetMs: IST_OFFSET_MS, sizeMs: groupBy === 'hour' ? HOUR_MS : DAY_MS };
  }

  /** A SQL bucket (IST-shifted epoch ms, floored) to the same key getBucketKey gives. */
  private bucketKeyOf(bucket: number, groupBy: 'day' | 'hour'): string {
    return groupBy === 'hour'
      ? new Date(bucket - IST_OFFSET_MS).toISOString()
      : new Date(bucket).toISOString().split('T')[0];
  }

  private timeBuckets(startDate: Date, endDate: Date, groupBy: 'day' | 'hour'): string[] {
    return groupBy === 'hour'
      ? this.generateHourlyTimeBuckets(startDate, endDate)
      : this.generateDailyTimeBuckets(startDate, endDate);
  }

  /** Every bucket of the window, with the SQL counts where there are any and 0 elsewhere. */
  private fillBuckets(startDate: Date, endDate: Date, groupBy: 'day' | 'hour', rows: Array<{ bucket: number; count: number }>): { date: string; value: number }[] {
    const counts = new Map(rows.map(r => [this.bucketKeyOf(r.bucket, groupBy), r.count]));
    return this.timeBuckets(startDate, endDate, groupBy)
      .map(date => ({ date, value: counts.get(date) ?? 0 }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  /** Start of today in IST (as UTC) and now, minute-quantized like getDateFilter. */
  private todayIST(): { startOfTodayUTC: Date; now: Date } {
    const now = floorToMinute(new Date());
    const istTime = new Date(now.getTime() + IST_OFFSET_MS);
    const startOfTodayIST = new Date(Date.UTC(istTime.getUTCFullYear(), istTime.getUTCMonth(), istTime.getUTCDate()));
    return { startOfTodayUTC: new Date(startOfTodayIST.getTime() - IST_OFFSET_MS), now };
  }

  private prisma = this.getDbInstance();

  /**
   * Get IDs of real users (userType: 'USER'), excludes bots
   */
  private requireWorkspaceId(workspaceId?: string): string {
    if (!workspaceId) {
      throw new Error('Workspace ID is required for analytics queries');
    }

    return workspaceId;
  }

  private getWorkspaceFilter(filters: AnalyticsFilters): { workspaceId: string } {
    return { workspaceId: this.requireWorkspaceId(filters.workspaceId) };
  }

  private getCallWorkspaceFilter(workspaceId: string, userIds: string[]): Prisma.CallWhereInput {
    return {
      OR: [
        { channel: { workspaceId } },
        { channelId: null, createdByUserId: { in: userIds } }
      ]
    };
  }

  private async getUsersId(workspaceId: string): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: { userType: UserType.USER, workspaceId: this.requireWorkspaceId(workspaceId) },
      select: { id: true }
    });
    return users.map(u => u.id);
  }

  /**
   * Helper to generate bucket key for time-series data
   * Converts timestamps to IST and rounds to hour for hourly grouping
   */
  private getBucketKey(timestamp: Date, groupBy: 'day' | 'hour'): string {
    if (groupBy === 'hour') {
      // Convert to IST and round to hour to match bucket keys
      const istTime = timestamp.getTime() + IST_OFFSET_MS;
      const roundedISTTime = Math.floor(istTime / HOUR_MS) * HOUR_MS;
      const utcTime = roundedISTTime - IST_OFFSET_MS;
      return new Date(utcTime).toISOString();
    } else {
      // Convert to IST for daily bucketing
      const istTime = new Date(timestamp.getTime() + IST_OFFSET_MS);
      return istTime.toISOString().split('T')[0];
    }
  }

  /**
   * Helper method to extract start and end dates from date condition
   * Centralizes the logic to avoid code duplication across time-series methods
   */
  private getDateRange(dateCondition: Date | { gte: Date; lte?: Date }): { startDate: Date; endDate: Date } {
    const startDate = typeof dateCondition === 'object' && 'gte' in dateCondition 
      ? dateCondition.gte 
      : dateCondition;
    const endDate = typeof dateCondition === 'object' && 'lte' in dateCondition && dateCondition.lte 
      ? dateCondition.lte 
      : new Date();
    
    return { startDate, endDate };
  }

  /**
     * Get overview statistics
     */
  /**
   * Get workflow metrics bucketed by workflowType and status
   */
  async getWorkflowMetrics(filters: AnalyticsFilters) {
    const dateFilter = getDateFilter(filters);
    const workspaceFilter = this.getWorkspaceFilter(filters);
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    const groupedData = await this.prisma.workflow.groupBy({
      by: ['workflowType', 'status'],
      where: {
        createdAt: dateCondition,
        NOT: { workflowType: 'Automations' },
        ...workspaceFilter
      },
      _count: {
        id: true
      }
    });

    return groupedData;
  }

  /**
   * UNIFIED: Get messages exchanged statistics - ALWAYS returns time-series data
   * This replaces the old getMessagesExchanged() and ensures consistency
   */
  async getMessagesExchanged(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number; channelMessages: number; dmMessages: number; groupDmMessages: number }[]> {
    // Always use day groupby for consistency - no more "none" option
    return this.getMessagesExchangedTimeSeries(filters, groupBy);
  }

  /**
   * Get active users statistics
   * Counts distinct users who performed any activity (messages, reactions, file uploads,
   * tickets, ticket edits, canvases) — one SQL count across every source.
   */
  async getActiveUsers(filters: AnalyticsFilters): Promise<number> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    return activeUserCount(this.prisma, this.messageQuery(this.dateConditionOf(filters), workspaceId));
  }

  /**
   * Get overall messages per user average for the entire time period
   */
  async getOverallMessagesPerUser(filters: AnalyticsFilters): Promise<number> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const { messages, senders } = await filteredMessageStats(this.prisma, this.messageQuery(this.dateConditionOf(filters), workspaceId));
    return senders > 0
      ? Math.round((messages / senders) * 100) / 100 // Round to 2 decimal places
      : 0;
  }


  /**
   * Get current active users grouped by presence status
   */
  async getCurrentActiveUsers(workspaceId: string): Promise<{ userStatus: string; userCount: number; percentage: number }[]> {
    const scopedWorkspaceId = this.requireWorkspaceId(workspaceId);

    // Get users grouped by their presence status
    const userPresenceStats = await this.prisma.userPresence.groupBy({
      by: ['status'],
      where: {
        user: {
          workspaceId: scopedWorkspaceId
        }
      },
      _count: {
        status: true,
      },
    });

    // Get total user count
    const totalUsers = await this.prisma.userPresence.count({
      where: {
        user: {
          workspaceId: scopedWorkspaceId
        }
      }
    });

    // Transform the data and calculate percentages
    const results = userPresenceStats.map(stat => ({
      userStatus: stat.status,
      userCount: stat._count.status,
      percentage: totalUsers > 0 ? Math.round((stat._count.status / totalUsers) * 100) : 0,
    }));

    return results;
  }

  /**
   * Get files shared statistics
   * Counts the number of file attachments shared in the selected time period
   */
  async getFilesShared(filters: AnalyticsFilters): Promise<number> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    return chatAttachmentCount(this.prisma, this.messageQuery(this.dateConditionOf(filters), workspaceId));
  }


  /**
   * Get messages exchanged time-series data: per-bucket totals split by channel scope, counted in SQL
   */
  async getMessagesExchangedTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number; channelMessages: number; dmMessages: number; groupDmMessages: number }[]> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const dateCondition = this.dateConditionOf(filters);
    const { startDate, endDate } = this.getDateRange(dateCondition);
    const rows = await filteredMessageStatsByBucket(this.prisma, this.messageQuery(dateCondition, workspaceId), this.bucketSpec(groupBy));
    const byKey = new Map(rows.map(r => [this.bucketKeyOf(r.bucket, groupBy), r]));

    return this.timeBuckets(startDate, endDate, groupBy).map(dateKey => {
      const r = byKey.get(dateKey);
      return {
        date: dateKey,
        value: r?.messages ?? 0,
        channelMessages: r?.channelMessages ?? 0,
        dmMessages: r?.dmMessages ?? 0,
        groupDmMessages: r?.groupDmMessages ?? 0,
      };
    }).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Generate daily time buckets for a date range
   * Converts to IST timezone for proper day bucketing in Indian timezone
   */
  private generateDailyTimeBuckets(startDate: Date, endDate: Date): string[] {
    const buckets: string[] = [];
    
    // Convert start and end dates to IST for proper bucket generation
    const istStartDate = new Date(startDate.getTime() + IST_OFFSET_MS);
    const istEndDate = new Date(endDate.getTime() + IST_OFFSET_MS);
    
    // Initialize currentDate properly in IST
    const currentDate = new Date(istStartDate.toISOString().split('T')[0] + 'T00:00:00.000Z');

    while (currentDate <= istEndDate) {
      buckets.push(currentDate.toISOString().split('T')[0]);
      // Use UTC date operations to ensure consistent behavior
      currentDate.setUTCDate(currentDate.getUTCDate() + 1);
    }

    return buckets;
  }

  /**
   * Generate hourly time buckets for a date range
   * Frontend sends times in user timezone (as UTC). We need to bucket by IST hours
   * so convert to IST, floor to IST hours, then convert back to UTC for storage
   */
  private generateHourlyTimeBuckets(startDate: Date, endDate: Date): string[] {
    const buckets: string[] = [];
    
    // Convert to IST milliseconds
    const istStartTime = startDate.getTime() + IST_OFFSET_MS;
    const istEndTime = endDate.getTime() + IST_OFFSET_MS;
    
    // Floor both start and end to IST hour (include the hour containing the end time, not the next hour)
    const startHourIST = Math.floor(istStartTime / HOUR_MS) * HOUR_MS;
    const endHourIST = Math.floor(istEndTime / HOUR_MS) * HOUR_MS;

    // Generate hourly buckets in IST, but store as UTC equivalents
    for (let time = startHourIST; time <= endHourIST; time += HOUR_MS) {
      // Convert back to UTC by subtracting IST offset
      const utcTime = time - IST_OFFSET_MS;
      buckets.push(new Date(utcTime).toISOString());
    }

    return buckets;
  }

  /**
   * Get active users with both aggregate and time-series data in single call
   */
  async getActiveUsersWithChart(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{
    uniqueUsers: number;
    timeSeries: { date: string; value: number }[];
  }> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const dateCondition = this.dateConditionOf(filters);
    const { startDate, endDate } = this.getDateRange(dateCondition);
    const query = this.messageQuery(dateCondition, workspaceId);

    const [uniqueUsers, rows] = await Promise.all([
      activeUserCount(this.prisma, query),
      activeUserCountsByBucket(this.prisma, query, this.bucketSpec(groupBy)),
    ]);

    return { uniqueUsers, timeSeries: this.fillBuckets(startDate, endDate, groupBy, rows) };
  }

  /**
   * Get messages per user time-series data
   */
  async getMessagesPerUserTimeSeries(filters: AnalyticsFilters): Promise<{ date: string; value: number }[]> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const dateCondition = this.dateConditionOf(filters);
    const { startDate, endDate } = this.getDateRange(dateCondition);
    const rows = await filteredMessageStatsByBucket(this.prisma, this.messageQuery(dateCondition, workspaceId), this.bucketSpec('day'));

    return this.fillBuckets(startDate, endDate, 'day', rows.map(r => ({
      bucket: r.bucket,
      count: r.senders > 0 ? Math.round((r.messagesWithSender / r.senders) * 100) / 100 : 0,
    })));
  }

  /**
   * Get active channels aggregate count: distinct DEFAULT-scope channels with a counted message
   */
  async getActiveChannels(filters: AnalyticsFilters): Promise<number> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const { activeChannels } = await filteredMessageStats(this.prisma, this.messageQuery(this.dateConditionOf(filters), workspaceId));
    return activeChannels;
  }

  /**
   * Get active channels time-series data
   */
  async getActiveChannelsTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number }[]> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const dateCondition = this.dateConditionOf(filters);
    const { startDate, endDate } = this.getDateRange(dateCondition);
    const rows = await filteredMessageStatsByBucket(this.prisma, this.messageQuery(dateCondition, workspaceId), this.bucketSpec(groupBy));
    return this.fillBuckets(startDate, endDate, groupBy, rows.map(r => ({ bucket: r.bucket, count: r.activeChannels })));
  }

  /**
   * Get users onboarded count
   * Counts the number of users who were onboarded (created in user_presence table) in the selected time period
   */
  async getUsersOnboarded(filters: AnalyticsFilters): Promise<number> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Count users onboarded in the selected time period
    const usersOnboardedCount = await this.prisma.userPresence.count({
      where: {
        createdAt: dateCondition,
        user: {
          workspaceId
        }
      }
    });

    return usersOnboardedCount;
  }

  /**
   * Get users onboarded time-series data
   */
  async getUsersOnboardedTimeSeries(filters: AnalyticsFilters): Promise<{ date: string; value: number }[]> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Extract start and end dates using centralized helper method
    const { startDate, endDate } = this.getDateRange(dateCondition);

    // Get user presence records
    const userPresenceRecords = await this.prisma.userPresence.findMany({
      where: { createdAt: dateCondition, user: { workspaceId } },
      select: { createdAt: true },
    });

    // Generate time buckets
    const timeBuckets = this.generateDailyTimeBuckets(startDate, endDate);
    const bucketData = new Map<string, number>();

    // Initialize buckets
    timeBuckets.forEach(bucket => {
      bucketData.set(bucket, 0);
    });

    // Group user onboarding by time buckets
    userPresenceRecords.forEach(record => {
      // Convert UTC time to IST (UTC+5:30) for proper day bucketing
      const istTime = new Date(record.createdAt.getTime() + IST_OFFSET_MS);
      const bucketKey = istTime.toISOString().split('T')[0];
      if (bucketData.has(bucketKey)) {
        bucketData.set(bucketKey, bucketData.get(bucketKey)! + 1);
      }
    });

    // Convert to array format
    return timeBuckets.map(bucketKey => ({
      date: bucketKey,
      value: bucketData.get(bucketKey) || 0
    })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Get messages today count
   * Counts the number of messages sent today (in IST timezone)
   */
  async getMessagesToday(workspaceId?: string): Promise<number> {
    const scopedWorkspaceId = this.requireWorkspaceId(workspaceId);
    const { startOfTodayUTC, now } = this.todayIST();
    const { messages } = await filteredMessageStats(this.prisma, this.messageQuery({ gte: startOfTodayUTC, lte: now }, scopedWorkspaceId));
    return messages;
  }

  /**
   * Get messages today time-series data (hourly breakdown for today)
   */
  async getMessagesTodayTimeSeries(workspaceId?: string): Promise<{ date: string; value: number }[]> {
    const scopedWorkspaceId = this.requireWorkspaceId(workspaceId);
    const { startOfTodayUTC, now } = this.todayIST();
    const rows = await filteredMessageStatsByBucket(this.prisma, this.messageQuery({ gte: startOfTodayUTC, lte: now }, scopedWorkspaceId), this.bucketSpec('hour'));
    return this.fillBuckets(startOfTodayUTC, now, 'hour', rows.map(r => ({ bucket: r.bucket, count: r.messages })));
  }

  /**
   * Get number of tickets created
   * Counts the number of tickets created in the selected time period
   * Only counts tickets created by (userType: 'USER')
   */
  async getNumberOfTickets(filters: AnalyticsFilters): Promise<number> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    const userIds = await this.getUsersId(workspaceId);

    // Count tickets created in the selected time period by users only
    // Workspace-wide metric, not "tickets the caller can reach".
    const ticketsCount = await countUserCreatedTickets(this.prisma, dateCondition, workspaceId, userIds);

    return ticketsCount;
  }

  /**
   * Get number of tickets time-series data
   * Only counts tickets created by real users (userType: 'USER'), excludes bot-created tickets
   */
  async getNumberOfTicketsTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number }[]> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Extract start and end dates using centralized helper method
    const { startDate, endDate } = this.getDateRange(dateCondition);

    const userIds = await this.getUsersId(workspaceId);

    // Get tickets created by real users only
    // Workspace-wide metric, as in the count above.
    const tickets = await findUserCreatedTicketTimestamps(this.prisma, dateCondition, workspaceId, userIds);

    // Generate time buckets based on groupBy
    const timeBuckets = groupBy === 'hour'
      ? this.generateHourlyTimeBuckets(startDate, endDate)
      : this.generateDailyTimeBuckets(startDate, endDate);
    const bucketData = new Map<string, number>();

    // Initialize buckets
    timeBuckets.forEach(bucket => {
      bucketData.set(bucket, 0);
    });

    // Group tickets by time buckets
    tickets.forEach(ticket => {
      const bucketKey = this.getBucketKey(ticket.createdAt, groupBy);
      if (bucketData.has(bucketKey)) {
        bucketData.set(bucketKey, bucketData.get(bucketKey)! + 1);
      }
    });

    // Convert to array format
    return timeBuckets.map(bucketKey => ({
      date: bucketKey,
      value: bucketData.get(bucketKey) || 0
    })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Get number of active canvases
   * Counts the number of canvases that were edited in the selected time period
   * Only counts canvases created by real users (userType: 'USER'), excludes bot-created canvases
   */
  async getNumberOfCanvases(filters: AnalyticsFilters): Promise<number> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    const userIds = await this.getUsersId(workspaceId);

    // Count canvases edited in the selected time period by real users only
    // Workspace scope: a workspace-wide metric, not "canvases the caller can reach".
    const canvasesCount = await countUserEditedCanvases(this.prisma, dateCondition, userIds);

    return canvasesCount;
  }

  /**
   * Get number of canvases time-series data
   * Only counts canvases created by real users (userType: 'USER'), excludes bot-created canvases
   */
  async getNumberOfCanvasesTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number }[]> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Extract start and end dates using centralized helper method
    const { startDate, endDate } = this.getDateRange(dateCondition);

    const userIds = await this.getUsersId(workspaceId);

    // Get canvases created by real users only
    // Workspace scope: workspace-wide metric, as in getNumberOfCanvases.
    const canvases = await findUserEditedCanvasTimestamps(this.prisma, dateCondition, userIds);

    // Generate time buckets based on groupBy
    const timeBuckets = groupBy === 'hour'
      ? this.generateHourlyTimeBuckets(startDate, endDate)
      : this.generateDailyTimeBuckets(startDate, endDate);
    const bucketData = new Map<string, number>();

    // Initialize buckets
    timeBuckets.forEach(bucket => {
      bucketData.set(bucket, 0);
    });

    // Group canvases by time buckets
    canvases.forEach(canvas => {
      if (canvas.lastEditedAt) {
        const bucketKey = this.getBucketKey(canvas.lastEditedAt, groupBy);
        if (bucketData.has(bucketKey)) {
          bucketData.set(bucketKey, bucketData.get(bucketKey)! + 1);
        }
      }
    });

    // Convert to array format
    return timeBuckets.map(bucketKey => ({
      date: bucketKey,
      value: bucketData.get(bucketKey) || 0
    })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Get the calls that lasted more than 60 seconds in the selected time period
   * Calls and recordings live in the same table - HEADLESS calls are note taker recordings,
   * every other call type is a regular call
   */
  private async getValidCalls(filters: AnalyticsFilters): Promise<{
    validCalls: { startedAt: Date; isRecording: boolean }[];
    dateCondition: Date | { gte: Date; lte?: Date };
  }> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const userIds = await this.getUsersId(workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Get all calls in the date range
    const calls = await findCallsWithType(this.prisma, dateCondition, this.getCallWorkspaceFilter(workspaceId, userIds));

    // Filter for calls that lasted more than 60 seconds
    const validCalls = calls
      .filter(call => {
        if (!call.endedAt) return false;
        const duration = (call.endedAt.getTime() - call.startedAt.getTime()) / 1000;
        return duration > 60;
      })
      .map(call => ({
        startedAt: call.startedAt,
        isRecording: call.callType === CallType.HEADLESS
      }));

    return { validCalls, dateCondition };
  }

  /**
   * Get number of calls and recordings
   * Counts the calls started in the selected time period, split into regular calls
   * and note taker recordings
   */
  async getNumberOfCalls(filters: AnalyticsFilters): Promise<CallsBreakdown> {
    const { validCalls } = await this.getValidCalls(filters);

    return {
      calls: validCalls.filter(call => !call.isRecording).length,
      recordings: validCalls.filter(call => call.isRecording).length
    };
  }

  /**
   * Get number of calls time-series data
   * Each point carries the call and recording counts for its bucket
   */
  async getNumberOfCallsTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<CallsTimeSeriesPoint[]> {
    const { validCalls, dateCondition } = await this.getValidCalls(filters);

    // Extract start and end dates using centralized helper method
    const { startDate, endDate } = this.getDateRange(dateCondition);

    // Generate time buckets based on groupBy
    const timeBuckets = groupBy === 'hour'
      ? this.generateHourlyTimeBuckets(startDate, endDate)
      : this.generateDailyTimeBuckets(startDate, endDate);
    const callBuckets = new Map<string, number>();
    const recordingBuckets = new Map<string, number>();

    // Initialize buckets
    timeBuckets.forEach(bucket => {
      callBuckets.set(bucket, 0);
      recordingBuckets.set(bucket, 0);
    });

    // Group calls by time buckets
    validCalls.forEach(call => {
      const bucketKey = this.getBucketKey(call.startedAt, groupBy);
      const bucketData = call.isRecording ? recordingBuckets : callBuckets;
      if (bucketData.has(bucketKey)) {
        bucketData.set(bucketKey, bucketData.get(bucketKey)! + 1);
      }
    });

    // Convert to array format
    return timeBuckets.map(bucketKey => ({
      date: bucketKey,
      calls: callBuckets.get(bucketKey) || 0,
      recordings: recordingBuckets.get(bucketKey) || 0
    })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Get total duration of calls in the selected time period (in minutes)
   * Only counts calls that lasted more than 60 seconds
   */
  async getTotalCallsDuration(filters: AnalyticsFilters): Promise<number> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const userIds = await this.getUsersId(workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Get calls that have both start and end times
    const calls = await findEndedCalls(this.prisma, dateCondition, this.getCallWorkspaceFilter(workspaceId, userIds));

    // Filter for calls that lasted more than 60 seconds and sum their durations
    let totalDurationSeconds = 0;
    calls.forEach(call => {
      if (!call.endedAt) return;
      const duration = (call.endedAt.getTime() - call.startedAt.getTime()) / 1000;
      if (duration <= 60) return;

      totalDurationSeconds += duration;
    });

    // Return total duration in minutes (rounded to 1 decimal place)
    return Math.round((totalDurationSeconds / 60) * 10) / 10;
  }

  /**
   * Get total duration of calls time-series data (in minutes per day)
   * Only counts calls that lasted more than 60 seconds
   */
  async getTotalCallsDurationTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number }[]> {
    const dateFilter = getDateFilter(filters);
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const userIds = await this.getUsersId(workspaceId);

    // Build date condition for Prisma query
    const dateCondition = typeof dateFilter === 'object' && 'gte' in dateFilter
      ? dateFilter
      : { gte: dateFilter };

    // Extract start and end dates using centralized helper method
    const { startDate, endDate } = this.getDateRange(dateCondition);

    // Get calls that have both start and end times
    const calls = await findEndedCalls(this.prisma, dateCondition, this.getCallWorkspaceFilter(workspaceId, userIds));

    // Generate time buckets based on groupBy
    const timeBuckets = groupBy === 'hour'
      ? this.generateHourlyTimeBuckets(startDate, endDate)
      : this.generateDailyTimeBuckets(startDate, endDate);
    const bucketData = new Map<string, number>();

    // Initialize buckets
    timeBuckets.forEach(bucket => {
      bucketData.set(bucket, 0);
    });

    // Group calls by time buckets and sum durations (in seconds initially)
    calls.forEach(call => {
      if (!call.endedAt) return;
      const duration = (call.endedAt.getTime() - call.startedAt.getTime()) / 1000;
      if (duration <= 60) return;

      const bucketKey = this.getBucketKey(call.startedAt, groupBy);
      if (bucketData.has(bucketKey)) {
        bucketData.set(bucketKey, bucketData.get(bucketKey)! + duration);
      }
    });

    // Convert to array format with values in minutes
    return timeBuckets.map(bucketKey => ({
      date: bucketKey,
      value: Math.round((bucketData.get(bucketKey) || 0) / 60 * 10) / 10 // Convert to minutes with 1 decimal
    })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Get files shared time-series data
   */
  async getFilesSharedTimeSeries(filters: AnalyticsFilters, groupBy: 'day' | 'hour'): Promise<{ date: string; value: number }[]> {
    const workspaceId = this.requireWorkspaceId(filters.workspaceId);
    const dateCondition = this.dateConditionOf(filters);
    const { startDate, endDate } = this.getDateRange(dateCondition);
    const rows = await chatAttachmentCountsByBucket(this.prisma, this.messageQuery(dateCondition, workspaceId), this.bucketSpec(groupBy));
    return this.fillBuckets(startDate, endDate, groupBy, rows);
  }

}
