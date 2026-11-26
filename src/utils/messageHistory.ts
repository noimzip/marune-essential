import type { Collection, Snowflake } from 'discord.js';

/**
 * Shared cursor-paginated scan over a channel's message history.
 *
 * Pages through the most recent messages (newest first, walking `before`
 * backwards) until `predicate` matches, the history is exhausted, or the
 * optional stop condition ends the scan. Throws when Discord fails to
 * advance the pagination cursor, which previously was inlined at every
 * call site.
 */
export interface HistoryScanOptions<TMessage> {
  /** Page size requested per fetch (Discord max 100). */
  limit: number;
  /** Stops the scan early without a match (e.g. a day boundary). */
  shouldStop?: (oldestFetched: TMessage) => boolean;
  /** Called when Discord returns the same cursor twice. */
  onCursorStall?: () => Error;
}

export async function findMessageByPredicate<TMessage>(
  fetchPage: (options: { before?: Snowflake; limit: number }) => Promise<Collection<Snowflake, TMessage>>,
  predicate: (message: TMessage) => boolean,
  { limit, shouldStop, onCursorStall }: HistoryScanOptions<TMessage>
): Promise<TMessage | null> {
  let before: Snowflake | undefined;
  while (true) {
    const messages = await fetchPage({ before, limit });
    for (const message of messages.values()) {
      if (predicate(message)) return message;
    }

    const oldestId = messages.lastKey();
    const oldest = messages.last();
    if (!oldestId || !oldest || messages.size < limit) return null;
    if (shouldStop?.(oldest)) return null;
    if (oldestId === before) {
      throw onCursorStall?.() ?? new Error('Discord did not advance the message history cursor.');
    }
    before = oldestId;
  }
}
