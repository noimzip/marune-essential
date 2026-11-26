import { Cron } from 'croner';
import type { Client } from 'discord.js';
import { getConfig } from './config.js';
import { runDailyLifecycle, type LifecycleResult } from './services/channelManager.js';
import { runForumCleanup } from './services/forumManager.js';
import { pendingAssignmentTopic, startAssignmentPosting, type AssignmentPoster } from './services/assignmentPosting.js';
import { formatJSTDateSlash } from './utils/dateUtils.js';

const CHANNEL_RETRY_INTERVAL_MS = 5 * 60 * 1000;

export interface DailyScheduler {
  nextRun(): Date | null;
  stop(): void;
}

export interface DailyChannelBatchOptions {
  /** Skip the past-channel confirmation/deletion pass (startup recovery). */
  createOnly: boolean;
  /** Restricts channel creation to the batch's reference day. */
  canCreate?: () => boolean;
  /** Poster used to publish today's WebClass assignment list. */
  assignmentPosting: AssignmentPoster | null;
}

export interface DailyChannelBatchOutcome {
  result: LifecycleResult;
  /** In-flight assignment post for today's channel (never rejects; the poster retries internally). */
  assignmentPost: Promise<void> | null;
}

/**
 * Runs the daily disposable-channel lifecycle with the pending WebClass assignment topic,
 * then triggers the assignment post for today's channel. Shared by the midnight cron job
 * and /daily-batch-run so a manual run recovers exactly what the scheduler would have.
 */
export async function runDailyChannelBatch(
  client: Client,
  referenceDate: Date,
  options: DailyChannelBatchOptions
): Promise<DailyChannelBatchOutcome> {
  const result = await runDailyLifecycle(client, referenceDate, {
    createOnly: options.createOnly,
    canCreate: options.canCreate,
    createTopic: options.assignmentPosting ? pendingAssignmentTopic(referenceDate) : undefined,
  });
  let assignmentPost: Promise<void> | null = null;
  if (result.todayChannel && options.canCreate?.() !== false) {
    // The scheduler ignores this promise (the poster handles its own retries), but the
    // /daily-batch-run wrapper awaits it before disposing of its one-shot poster.
    assignmentPost = options.assignmentPosting
      ? options.assignmentPosting.post(referenceDate, result.todayChannel, result.created)
      : null;
  }
  return { result, assignmentPost };
}

export function startDailyScheduler(client: Client): DailyScheduler {
  console.log('[Scheduler] Initializing daily lifecycle cron job at 00:00:00 JST...');

  const assignmentPosting = getConfig().WEBCLASS_ENABLED ? startAssignmentPosting(client) : null;
  let channelRetry: ReturnType<typeof setTimeout> | undefined;
  let channelRecovery: Promise<void> | undefined;
  let stopped = false;
  // Parts of today's midnight batch that failed and still need the recovery retry. Re-running
  // is safe: duplicate confirmations are guarded by the per-day notice check and the forum
  // cleanup skips threads that were already confirmed or kept.
  let lifecyclePending = false;
  let forumCleanupPending = false;
  let createPending = false;

  function retryNeeded(): boolean {
    return lifecyclePending || forumCleanupPending || createPending;
  }

  function isCurrentDay(date: Date): boolean {
    return !stopped && formatJSTDateSlash(date) === formatJSTDateSlash(new Date());
  }

  function clearChannelRetry(): void {
    if (channelRetry) clearTimeout(channelRetry);
    channelRetry = undefined;
  }

  function scheduleChannelRetry(date: Date): void {
    if (!isCurrentDay(date) || channelRetry) return;
    channelRetry = setTimeout(() => {
      channelRetry = undefined;
      recoverTodayChannel(date);
    }, CHANNEL_RETRY_INTERVAL_MS);
    channelRetry.unref();
  }

  async function runChannelBatch(referenceDate: Date, createOnly: boolean): Promise<void> {
    try {
      const { result, assignmentPost } = await runDailyChannelBatch(client, referenceDate, {
        createOnly,
        canCreate: () => isCurrentDay(referenceDate),
        assignmentPosting,
      });
      // The poster handles its own retry loop; a rejection here is already logged there.
      assignmentPost?.catch(() => {});
      if (result.todayChannel) {
        createPending = false;
        // A returned result means the lifecycle pass itself completed (creation errors are
        // captured in result.errors), so only the creation may still need a retry.
        if (!createOnly) lifecyclePending = false;
        if (!retryNeeded()) clearChannelRetry();
      } else {
        createPending = true;
        scheduleChannelRetry(referenceDate);
      }
      if (!createOnly) {
        const todayStatus = result.created
          ? `Created #${result.createdChannelName}`
          : result.todayChannel ? 'Already exists' : 'Unavailable';
        console.log(
          `[Scheduler] Disposable channel batch finished.\n` +
            `  - Today's channel: ${todayStatus}\n` +
            `  - Confirm sent: ${result.confirmSentChannels.length} (${result.confirmSentChannels.join(', ') || 'none'})\n` +
            `  - Deleted: ${result.deletedChannels.length} (${result.deletedChannels.join(', ') || 'none'})\n` +
            `  - Errors: ${result.errors.length}`
        );
      }
    } catch (error) {
      console.error('[Scheduler] Failed to execute daily channel lifecycle:', error);
      // The lifecycle pass threw, so today's confirmations and 7-day deletions may be
      // missing; the retry must re-run the full pass, not creation only.
      if (!createOnly) lifecyclePending = true;
      createPending = true;
      scheduleChannelRetry(referenceDate);
    }
  }

  async function runForumCleanupBatch(referenceDate: Date): Promise<void> {
    try {
      const forumResult = await runForumCleanup(client);
      forumCleanupPending = false;
      if (!retryNeeded()) clearChannelRetry();
      console.log(
        `[Scheduler] Forum cleanup batch finished.\n` +
          `  - Forums inspected: ${forumResult.inspectedForumCount}\n` +
          `  - Threads inspected: ${forumResult.inspectedThreadCount} (pinned skipped: ${forumResult.skippedPinnedCount})\n` +
          `  - Confirm sent: ${forumResult.confirmSentThreads.length} (${forumResult.confirmSentThreads.map((t) => t.threadName).join(', ') || 'none'})\n` +
          `  - Errors: ${forumResult.errors.length}`
      );
    } catch (error) {
      console.error('[Scheduler] Failed to execute forum cleanup batch:', error);
      forumCleanupPending = true;
      scheduleChannelRetry(referenceDate);
    }
  }

  function recoverTodayChannel(date: Date): void {
    if (!isCurrentDay(date)) return;
    channelRecovery = runRecovery(date).finally(() => {
      channelRecovery = undefined;
      // The retry timer is one-shot; re-arm it while anything is still pending.
      if (retryNeeded()) scheduleChannelRetry(date);
    });
  }

  async function runRecovery(date: Date): Promise<void> {
    if (lifecyclePending) {
      // The midnight lifecycle threw: re-run the full pass, not creation only.
      await runChannelBatch(date, false);
    } else if (createPending) {
      // Only today's channel creation failed: retry creation without repeating
      // past-channel confirmations or deletions.
      await runChannelBatch(date, true);
    } else if (!forumCleanupPending) {
      // Startup recovery for a day whose midnight batch may have been missed entirely:
      // only ensure today's channel exists, without repeating past-channel or forum work.
      await runChannelBatch(date, true);
    }
    if (forumCleanupPending) await runForumCleanupBatch(date);
  }

  const job = new Cron(
    '0 0 0 * * *',
    {
      timezone: 'Asia/Tokyo',
      catch: (err) => {
        console.error('[Scheduler] Error occurred in cron job handler:', err);
      },
    },
    async () => {
      const referenceDate = new Date();
      console.log(`[Scheduler] Daily batch triggered at ${referenceDate.toISOString()}`);

      clearChannelRetry();
      await channelRecovery;
      if (stopped) return;
      lifecyclePending = false;
      forumCleanupPending = false;
      await runChannelBatch(referenceDate, false);
      if (stopped) return;

      // 2. Inactive forum thread cleanup check
      await runForumCleanupBatch(referenceDate);
    }
  );

  const nextRun = job.nextRun();
  console.log(
    `[Scheduler] Cron scheduled. Next run at: ${nextRun ? nextRun.toISOString() : 'unknown'} (${
      nextRun?.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) ?? ''
    } JST)`
  );

  recoverTodayChannel(new Date());

  return {
    nextRun: () => job.nextRun(),
    stop() {
      stopped = true;
      job.stop();
      clearChannelRetry();
      assignmentPosting?.stop();
    },
  };
}
