import { beforeEach, describe, it, expect, vi } from 'vitest';
import { ChannelFlags, ChannelFlagsBitField, ChannelType, Collection, type Interaction, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { configSchema, setConfig } from '../src/config.js';
import { formatChannelName } from '../src/utils/dateUtils.js';
import { handleInteraction } from '../src/handlers/interactionHandler.js';
import { BUTTON_IDS } from '../src/services/channelManager.js';
import * as channelManager from '../src/services/channelManager.js';
import {
  FORUM_BUTTON_IDS,
  FORUM_CONFIRM_MARKER,
  FORUM_KEEP_MARKER,
} from '../src/services/forumManager.js';
import * as forumManager from '../src/services/forumManager.js';

const guildId = 'guild-1';
const categoryId = 'category-1';

function mockButton(customId: string, channelId: string, ...channels: { id: string }[]) {
  const channelMap = new Map(channels.map((channel) => [channel.id, channel]));
  const fetch = vi.fn(async (id: string) => channelMap.get(id) ?? null);
  const interaction = {
    isChatInputCommand: () => false,
    isButton: () => true,
    customId,
    channelId,
    guildId,
    guild: { channels: { fetch } },
    client: { channels: { fetch: vi.fn().mockResolvedValue(null) } },
    memberPermissions: { has: (permission: bigint) => permission === PermissionFlagsBits.ManageChannels },
    user: { id: 'moderator', tag: 'Moderator#0001' },
    message: { id: 'confirmation' },
    channel: null as object | null,
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    deferUpdate: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  };
  return { interaction, fetch, run: () => handleInteraction(interaction as unknown as Interaction) };
}

function makeDisposableChannel() {
  const createdAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  return {
    id: 'daily-1',
    type: ChannelType.GuildText,
    guildId,
    parentId: categoryId,
    name: formatChannelName(createdAt),
    createdAt,
    delete: vi.fn().mockResolvedValue(undefined),
  };
}

function makeForumThread() {
  const bot = { id: 'bot-1' };
  const forum = {
    id: 'forum-1',
    type: ChannelType.GuildForum,
    guildId,
    guild: { members: { me: bot } },
    permissionsFor: vi.fn().mockReturnValue({ has: () => true }),
  };
  const confirmation = {
    id: 'confirmation',
    author: bot,
    content: FORUM_CONFIRM_MARKER,
    components: [],
  };
  const history = new Collection<string, { author: { id: string }; content: string }>();
  const messages = {
    fetch: vi.fn(async (options: { message?: string }) => options.message ? confirmation : history),
  };
  const thread = {
    id: 'thread-1',
    type: ChannelType.PublicThread,
    guildId,
    parentId: forum.id,
    flags: new ChannelFlagsBitField(),
    archived: false,
    name: 'forum thread',
    messages,
    setArchived: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  return { forum, thread, confirmation, history };
}

describe('interactionHandler', () => {
  beforeEach(() => {
    setConfig(configSchema.parse({ DISCORD_TOKEN: 'test', GUILD_ID: guildId, CATEGORY_ID: categoryId }));
  });

  describe('Slash Command: daily-batch-run', () => {
    it('rejects user without ManageChannels permission', async () => {
      const mockInteraction: any = {
        isChatInputCommand: () => true,
        isButton: () => false,
        commandName: 'daily-batch-run',
        memberPermissions: {
          has: vi.fn().mockReturnValue(false),
        },
        reply: vi.fn().mockResolvedValue({}),
      };

      await handleInteraction(mockInteraction);

      expect(mockInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('「チャンネルの管理」権限が必要です'),
          flags: [MessageFlags.Ephemeral],
        })
      );
    });
    it('executes batch lifecycle when user has ManageChannels permission', async () => {
      const mockResult = {
        created: true,
        createdChannel: null,
        todayChannel: null,
        createdChannelName: '使い捨て会話_11月12日',
        confirmSentChannels: ['使い捨て会話_11月11日'],
        deletedChannels: ['使い捨て会話_11月05日'],
        skippedChannels: [],
        errors: [],
      };

      vi.spyOn(channelManager, 'runDailyLifecycle').mockResolvedValue(mockResult);

      const mockInteraction: any = {
        isChatInputCommand: () => true,
        isButton: () => false,
        commandName: 'daily-batch-run',
        guildId,
        memberPermissions: {
          has: (perm: bigint) => perm === PermissionFlagsBits.ManageChannels,
        },
        deferReply: vi.fn().mockResolvedValue({}),
        editReply: vi.fn().mockResolvedValue({}),
        client: {},
      };

      await handleInteraction(mockInteraction);

      expect(mockInteraction.deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
      expect(mockInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('定期バッチの即時実行が完了しました'),
        })
      );
    });
  });

  describe('Buttons', () => {
    it('rejects button click if user lacks ManageChannels permission', async () => {
      const mockInteraction: any = {
        isChatInputCommand: () => false,
        isButton: () => true,
        customId: BUTTON_IDS.CONFIRM_DELETE,
        memberPermissions: {
          has: vi.fn().mockReturnValue(false),
        },
        reply: vi.fn().mockResolvedValue({}),
      };

      await handleInteraction(mockInteraction);

      expect(mockInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('「チャンネルの管理」権限が必要です'),
          flags: [MessageFlags.Ephemeral],
        })
      );
    });

    it('fetches and deletes the current managed channel when authorized', async () => {
      const channel = makeDisposableChannel();
      const { interaction, fetch, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);

      await run();

      expect(fetch).toHaveBeenCalledWith(channel.id, { force: true, cache: false });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('チャンネルを削除しています') })
      );
      expect(channel.delete).toHaveBeenCalledWith(
        expect.stringContaining('ユーザー承認による使い捨てチャンネル手動削除')
      );
      expect(interaction.editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('チャンネルを削除しました') })
      );
    });

    it('does not throw when the success editReply fails after channel deletion', async () => {
      const channel = makeDisposableChannel();
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);
      interaction.editReply.mockImplementation(async (options: any) => {
        if (options?.content?.includes('削除しました')) {
          throw new Error('webhook token expired');
        }
        return undefined;
      });

      await expect(run()).resolves.toBeUndefined();

      expect(channel.delete).toHaveBeenCalledOnce();
    });

    it('falls back to a fresh client lookup when the channel is missing in the guild lookup', async () => {
      const channel = makeDisposableChannel();
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id);
      interaction.client.channels.fetch.mockResolvedValue(channel);

      await run();

      expect(interaction.client.channels.fetch).toHaveBeenCalledWith(channel.id, { force: true, cache: false });
      expect(channel.delete).toHaveBeenCalledOnce();
    });

    it('falls back to a fresh client lookup when the guild fetch throws (10003)', async () => {
      const channel = makeDisposableChannel();
      const { interaction, fetch, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id);
      fetch.mockRejectedValue({ code: 10003, message: 'Unknown Channel' });
      interaction.client.channels.fetch.mockResolvedValue(channel);

      await run();

      expect(interaction.client.channels.fetch).toHaveBeenCalledWith(channel.id, { force: true, cache: false });
      expect(channel.delete).toHaveBeenCalledOnce();
    });

    it('does not delete and replies that verification is impossible when both lookups reject', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const channel = makeDisposableChannel();
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id);
      interaction.guild.channels.fetch.mockRejectedValue(new Error('Discord connection lost'));
      interaction.client.channels.fetch.mockRejectedValue(new Error('Discord connection lost'));

      try {
        await run();

        expect(channel.delete).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Failed to verify current channel'),
          expect.any(Error)
        );
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({ content: expect.stringContaining('現在のチャンネル情報を確認できない') })
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('does not delete a channel returned by the client lookup from another guild', async () => {
      const channel = makeDisposableChannel();
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id);
      interaction.guild.channels.fetch.mockResolvedValue(null);
      interaction.client.channels.fetch.mockResolvedValue({ ...channel, guildId: 'another-guild' });

      await run();

      expect(channel.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('現在のチャンネル情報を確認できない') })
      );
    });

    it('skips deletion when the button was pressed in a foreign guild', async () => {
      const channel = makeDisposableChannel();
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);
      interaction.guildId = 'another-guild';

      await run();

      expect(interaction.guild.channels.fetch).not.toHaveBeenCalled();
      expect(channel.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('現在のチャンネル情報を確認できない') })
      );
    });

    it.each([{ parentId: 'elsewhere' }, { name: 'renamed' }])('does not delete when the channel changed: %o', async (change) => {
      const original = makeDisposableChannel();
      const current = { ...original, ...change };
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, current.id, current);
      interaction.channel = original;

      await run();

      expect(current.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('削除対象の使い捨て会話ではありません') })
      );
    });

    it('handles permission denied error (50013) on channel delete', async () => {
      const channel = makeDisposableChannel();
      channel.delete.mockRejectedValue({ code: 50013, message: 'Missing Permissions' });
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);

      await run();

      expect(interaction.editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('Botにこのチャンネルを削除する権限') })
      );
    });

    it('handles unknown channel error (10003) on channel delete', async () => {
      const channel = makeDisposableChannel();
      channel.delete.mockRejectedValue({ code: 10003, message: 'Unknown Channel' });
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);

      await run();

      expect(interaction.editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('このチャンネルは既に削除されているか') })
      );
    });

    it('handles an unexpected error code on channel delete', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const channel = makeDisposableChannel();
      channel.delete.mockRejectedValue(new Error('Discord unavailable'));
      const { interaction, run } = mockButton(BUTTON_IDS.CONFIRM_DELETE, channel.id, channel);

      try {
        await run();

        expect(interaction.editReply).toHaveBeenLastCalledWith(
          expect.objectContaining({ content: expect.stringContaining('チャンネルの削除に失敗しました') })
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('postpones deletion on cancel button when authorized', async () => {
      const mockInteraction: any = {
        isChatInputCommand: () => false,
        isButton: () => true,
        customId: BUTTON_IDS.CANCEL_DELETE,
        memberPermissions: {
          has: (perm: bigint) => perm === PermissionFlagsBits.ManageChannels,
        },
        user: { id: 'user-123' },
        update: vi.fn().mockResolvedValue({}),
      };

      await handleInteraction(mockInteraction);

      expect(mockInteraction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('チャンネルの削除は保留されました'),
          components: [],
        })
      );
    });

    it('replies with an error when the cancel update fails', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const mockInteraction: any = {
        isChatInputCommand: () => false,
        isButton: () => true,
        customId: BUTTON_IDS.CANCEL_DELETE,
        memberPermissions: {
          has: (perm: bigint) => perm === PermissionFlagsBits.ManageChannels,
        },
        user: { id: 'user-123' },
        replied: false,
        deferred: false,
        update: vi.fn().mockRejectedValue(new Error('message update rejected')),
        reply: vi.fn().mockResolvedValue({}),
      };

      try {
        await handleInteraction(mockInteraction);

        expect(mockInteraction.reply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining('保留処理に失敗しました'),
            flags: [MessageFlags.Ephemeral],
          })
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('ignores buttons with unmanaged custom ids', async () => {
      const { interaction, run } = mockButton('some-other-button', 'daily-1');
      interaction.reply = vi.fn().mockResolvedValue(undefined);

      await run();

      expect(interaction.deferReply).not.toHaveBeenCalled();
      expect(interaction.reply).not.toHaveBeenCalled();
      expect(interaction.editReply).not.toHaveBeenCalled();
    });
  });

  describe('Forum Buttons', () => {
    it('rejects forum delete button when user lacks ManageChannels permission', async () => {
      const mockInteraction: any = {
        isChatInputCommand: () => false,
        isButton: () => true,
        customId: FORUM_BUTTON_IDS.CONFIRM_DELETE,
        memberPermissions: {
          has: vi.fn().mockReturnValue(false),
        },
        reply: vi.fn().mockResolvedValue({}),
      };

      await handleInteraction(mockInteraction);

      expect(mockInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('「チャンネルの管理」権限が必要です'),
          flags: [MessageFlags.Ephemeral],
        })
      );
    });

    it('refuses deletion when the parent cannot be verified as a forum', async () => {
      const { forum, thread } = makeForumThread();
      const parent = { ...forum, type: ChannelType.GuildText };
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, parent);

      await run();

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('フォーラムチャンネル配下のトピック内でのみ有効') })
      );
      expect(thread.delete).not.toHaveBeenCalled();
    });

    it('does not delete when the button was pressed in a foreign guild', async () => {
      const { forum, thread } = makeForumThread();
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);
      interaction.guildId = 'another-guild';

      await run();

      expect(interaction.guild.channels.fetch).not.toHaveBeenCalled();
      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('フォーラムチャンネル配下のトピック内でのみ有効') })
      );
    });

    it('does not delete a thread from a foreign guild even when the client lookup finds it', async () => {
      const { forum, thread } = makeForumThread();
      const foreignThread = { ...thread, guildId: 'another-guild' };
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id);
      interaction.guild.channels.fetch.mockResolvedValue(null);
      interaction.client.channels.fetch.mockResolvedValue(foreignThread);

      await run();

      expect(foreignThread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('フォーラムチャンネル配下のトピック内でのみ有効') })
      );
    });

    it('deletes an uncached forum thread after checking the current confirmation and replies', async () => {
      const { forum, thread } = makeForumThread();
      const { interaction, fetch, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(fetch.mock.calls).toEqual([
        [thread.id, { force: true, cache: false }],
        [forum.id, { force: true, cache: false }],
      ]);
      expect(thread.messages.fetch).toHaveBeenLastCalledWith({ after: 'confirmation', limit: 100, cache: false });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('削除が承認されました') })
      );
      expect(thread.delete).toHaveBeenCalledWith(
        expect.stringContaining('長期未更新フォーラムトピック削除承認 (承認者: Moderator#0001)')
      );
    });

    it('does not delete a thread that was pinned after issuing the confirmation', async () => {
      const { forum, thread } = makeForumThread();
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);
      interaction.channel = { ...thread, flags: new ChannelFlagsBitField() };
      thread.flags.add(ChannelFlags.Pinned);

      await run();

      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('ピン留め') })
      );
    });

    it('does not delete a forum thread with new activity', async () => {
      const { forum, thread, history } = makeForumThread();
      history.set('reply', { author: { id: 'another-member' }, content: 'New activity' });
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('削除確認後に新しい投稿') })
      );
    });

    it('does not delete when message history is unavailable', async () => {
      const { forum, thread } = makeForumThread();
      thread.messages.fetch.mockRejectedValue(new Error('Discord history lookup failed'));
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('投稿を確認できない') })
      );
    });

    it('does not interpret empty history as inactivity when the bot lacks permission', async () => {
      const { forum, thread } = makeForumThread();
      forum.permissionsFor.mockReturnValue({ has: () => false });
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.messages.fetch).not.toHaveBeenCalled();
      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('投稿を確認する権限がない') })
      );
    });

    it('does not delete when the original confirmation was edited to keep', async () => {
      const { forum, thread, confirmation } = makeForumThread();
      confirmation.content = FORUM_KEEP_MARKER;
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('現在有効な削除確認ではない') })
      );
    });

    it('rejects a forged keep button whose message is not this bot’s confirmation', async () => {
      const { forum, thread, confirmation } = makeForumThread();
      confirmation.author = { id: 'another-bot' };
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CANCEL_KEEP, thread.id, thread, forum);

      await run();

      expect(thread.messages.fetch).toHaveBeenCalledWith({ message: 'confirmation', force: true, cache: false });
      expect(interaction.editReply).not.toHaveBeenCalled();
      expect(interaction.followUp).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('現在有効な削除確認ではない') })
      );
      expect(thread.setArchived).not.toHaveBeenCalled();
    });

    it('rejects a keep button when the target message cannot be fetched', async () => {
      const { forum, thread } = makeForumThread();
      thread.messages.fetch.mockRejectedValue(new Error('message deleted'));
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CANCEL_KEEP, thread.id, thread, forum);

      await run();

      expect(interaction.editReply).not.toHaveBeenCalled();
      expect(interaction.followUp).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('投稿を確認できない') })
      );
    });

    it('rejects a keep button when the bot lacks permission to verify the message', async () => {
      const { forum, thread } = makeForumThread();
      forum.permissionsFor.mockReturnValue({ has: () => false });
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CANCEL_KEEP, thread.id, thread, forum);

      await run();

      expect(thread.messages.fetch).not.toHaveBeenCalled();
      expect(interaction.followUp).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('権限がない') })
      );
    });

    it('refuses to delete a thread in an excluded forum', async () => {
      setConfig(configSchema.parse({
        DISCORD_TOKEN: 'test', GUILD_ID: guildId, CATEGORY_ID: categoryId, EXCLUDED_FORUM_IDS: 'forum-1',
      }));
      const { forum, thread } = makeForumThread();
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.messages.fetch).not.toHaveBeenCalled();
      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('削除確認の対象外') })
      );
    });

    it('does not delete when too many messages follow the confirmation to check them all', async () => {
      const { forum, thread, history } = makeForumThread();
      // 100 bot cleanup confirmations: none is a new human post, but the volume
      // cannot be fully verified, so deletion must still be skipped.
      for (let i = 100; i > 0; i -= 1) {
        history.set(String(i), { author: { id: 'bot-1' }, content: FORUM_CONFIRM_MARKER });
      }
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('すべて確認できない') })
      );
    });

    it.each([false, true])('edits the source message to keep and preserves archive state (archived: %s)', async (archived) => {
      const { forum, thread } = makeForumThread();
      thread.archived = archived;
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CANCEL_KEEP, thread.id, thread, forum);

      await run();

      expect(interaction.deferUpdate).toHaveBeenCalledOnce();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(FORUM_KEEP_MARKER),
          components: [],
          allowedMentions: { parse: [] },
        })
      );
      expect(thread.setArchived.mock.calls.map(([value]) => value)).toEqual(archived ? [false, true] : []);
    });

    it('restores the original archive state when the keep edit fails', async () => {
      const { forum, thread } = makeForumThread();
      thread.archived = true;
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CANCEL_KEEP, thread.id, thread, forum);
      interaction.editReply.mockRejectedValue(new Error('update failed'));

      await run();

      expect(thread.setArchived.mock.calls.map(([value]) => value)).toEqual([false, true]);
      expect(interaction.followUp).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('見送り処理に失敗') })
      );
    });

    it.each([false, true])('retries delete error 50083 and restores the archive on failure (fails: %s)', async (fails) => {
      const { forum, thread } = makeForumThread();
      thread.archived = true;
      thread.delete.mockRejectedValueOnce({ code: 50083, message: 'Thread is archived' });
      if (fails) {
        thread.delete.mockRejectedValueOnce(new Error('retry failed'));
      }
      const { run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).toHaveBeenCalledTimes(2);
      expect(thread.setArchived.mock.calls.map(([value]) => value)).toEqual(fails ? [false, true] : [false]);
    });

    it('restores the archive and skips the retry when new activity appears while opening', async () => {
      const { forum, thread, history } = makeForumThread();
      thread.archived = true;
      thread.delete.mockRejectedValueOnce({ code: 50083, message: 'Thread is archived' });
      thread.setArchived.mockImplementationOnce(async () => {
        history.set('new-reply', { author: { id: 'another-member' }, content: 'Reopened' });
      });
      const { interaction, run } = mockButton(FORUM_BUTTON_IDS.CONFIRM_DELETE, thread.id, thread, forum);

      await run();

      expect(thread.delete).toHaveBeenCalledTimes(1);
      expect(thread.setArchived.mock.calls.map(([value]) => value)).toEqual([false, true]);
      expect(interaction.editReply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: expect.stringContaining('削除確認後に新しい投稿') })
      );
    });
  });
});
