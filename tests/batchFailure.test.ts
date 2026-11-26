import { describe, expect, it, vi } from 'vitest';
import { BatchAlreadyRunningError } from '../src/utils/batchExecution.js';
import { describeBatchFailure, replyToBatchFailure } from '../src/commands/batchReport.js';

describe('describeBatchFailure', () => {
  it('explains that the batch is already running without logging', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(describeBatchFailure('daily-batch-run', new BatchAlreadyRunningError('daily-batch-run'))).toBe(
        'このバッチはすでに実行中です。完了後に再実行してください。'
      );
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('reports an unexpected error and logs it', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(describeBatchFailure('daily-batch-run', new Error('Discord unreachable'))).toBe(
        '⚠️ バッチ実行中にエラーが発生しました: Discord unreachable'
      );
      expect(describeBatchFailure('daily-batch-run', 'plain failure')).toBe(
        '⚠️ バッチ実行中にエラーが発生しました: plain failure'
      );
      expect(errorSpy).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('replyToBatchFailure', () => {
  it('sends the failure message without mentions and truncates it to 2000 characters', async () => {
    const editReply = vi.fn().mockResolvedValue(undefined);
    const interaction = {
      commandName: 'daily-batch-run',
      editReply,
    } as unknown as Parameters<typeof replyToBatchFailure>[0];

    await replyToBatchFailure(interaction, new Error('x'.repeat(2500)));

    const [reply] = editReply.mock.calls[0];
    expect(reply.content).toHaveLength(2000);
    expect(reply.content.startsWith('⚠️ バッチ実行中にエラーが発生しました: ')).toBe(true);
    expect(reply.allowedMentions).toEqual({ parse: [] });
  });
});
