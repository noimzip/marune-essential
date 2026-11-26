import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import { chromium, request } from 'playwright';
import { ASSIGNMENT_CACHE_MS, createAssignmentService } from '../src/services/webClass.js';

vi.mock('playwright', () => ({
  chromium: { launchPersistentContext: vi.fn() },
  request: { newContext: vi.fn() },
}));
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
  mkdtemp: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn(),
}));

const now = new Date('2026-11-19T00:00:00+09:00');
type RequestContext = Awaited<ReturnType<typeof request.newContext>>;
type BrowserContext = Awaited<ReturnType<typeof chromium.launchPersistentContext>>;

function jsonResponse(data: unknown) {
  return {
    ok: () => true,
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json' }),
    json: async () => data,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('WebClass assignments', () => {
  it('loads all courses, keeps submitted and unsubmitted rows, and sorts inclusive seven-day deadlines in JST', async () => {
    const assignment = (title: string, deadline: string | null, hidden = false) => ({
      contents_name: title, end_date: deadline, hidden_content: hidden,
    });
    const get = vi.fn(async (href: string) => {
      const url = new URL(href);
      if (url.pathname.endsWith('/courses')) {
        return jsonResponse([
          { group_id: 'old', group_name: '論理回路', year: 2025 },
          { group_id: 'new', group_name: 'プログラミング', year: 2026 },
        ]);
      }
      if (url.searchParams.get('group_id') === 'old') {
        return jsonResponse([
          { ...assignment('提出済み', '2026-11-26 00:00:00'), answer_datetime: '2026-11-18 09:00:00' },
          assignment('範囲外', '2026-11-26 00:00:01'),
        ]);
      }
      return jsonResponse([
        { ...assignment('未提出', '2026-11-19 00:00:00'), answer_datetime: null },
        assignment('期限切れ', '2026-11-18 23:59:59'),
        assignment('非表示', '2026-11-20 00:00:00', true),
        assignment('締切なし', null),
      ]);
    });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).resolves.toEqual([
      { course: 'プログラミング', title: '未提出', deadline: now.getTime() },
      { course: '論理回路', title: '提出済み', deadline: Date.parse('2026-11-26T00:00:00+09:00') },
    ]);
    expect(get).toHaveBeenCalledTimes(3);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports login HTML as an expired session when Microsoft requires user action', async () => {
    const get = vi.fn().mockResolvedValue({
      status: () => 200,
      ok: () => true,
      headers: () => ({ 'content-type': 'text/html; charset=UTF-8' }),
    });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);
    const close = vi.fn();
    const page = {
      goto: vi.fn(),
      getByRole: () => ({ waitFor: vi.fn().mockRejectedValue(new Error('Microsoft sign-in required')) }),
    };
    vi.mocked(chromium.launchPersistentContext).mockResolvedValue({ pages: () => [page], close } as unknown as BrowserContext);

    await expect(createAssignmentService()(now)).rejects.toThrow(/再ログイン/);
    expect(get).toHaveBeenCalledWith(expect.any(String), { maxRedirects: 0 });
    expect(dispose).toHaveBeenCalledOnce();
    expect(chromium.launchPersistentContext).toHaveBeenCalledWith(
      expect.stringMatching(/chrome$/), expect.objectContaining({ headless: true })
    );
    expect(close).toHaveBeenCalledOnce();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('uses the normal Microsoft SSO flow once and retries with the refreshed WebClass session', async () => {
    const expired = {
      get: vi.fn().mockResolvedValue({ status: () => 302 }),
      dispose: vi.fn(),
    };
    const refreshed = {
      get: vi.fn().mockResolvedValue(jsonResponse([])),
      dispose: vi.fn(),
    };
    vi.mocked(request.newContext)
      .mockResolvedValueOnce(expired as unknown as RequestContext)
      .mockResolvedValueOnce(refreshed as unknown as RequestContext);

    const page = { goto: vi.fn(), getByRole: () => ({ waitFor: vi.fn() }) };
    const context = {
      pages: () => [page],
      request: refreshed,
      close: vi.fn(),
      cookies: vi.fn().mockResolvedValue([]),
    };
    vi.mocked(chromium.launchPersistentContext).mockResolvedValue(context as unknown as BrowserContext);
    vi.mocked(mkdtemp).mockResolvedValue('.webclass/login-test');

    await expect(createAssignmentService()(now)).resolves.toEqual([]);
    expect(expired.dispose).toHaveBeenCalledOnce();
    expect(chromium.launchPersistentContext).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledWith(expect.stringContaining('auth_mode=SAML'), expect.any(Object));
    expect(mkdir).toHaveBeenCalledWith('.webclass', { mode: 0o700, recursive: true });
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringContaining('login-test'), '{"cookies":[],"origins":[]}', { mode: 0o600 }
    );
    expect(rename).toHaveBeenCalledWith(expect.stringContaining('login-test'), expect.stringContaining('session.json'));
    expect(context.close).toHaveBeenCalledOnce();
    expect(request.newContext).toHaveBeenCalledTimes(2);
    expect(refreshed.dispose).toHaveBeenCalledOnce();
  });

  it('shares concurrent fetches and reuses results until the cache expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const load = vi.fn().mockResolvedValue([]);
    const upcoming = createAssignmentService(load);

    await Promise.all([upcoming(now), upcoming(now), upcoming(now, true)]);
    await upcoming(now);
    expect(load).toHaveBeenCalledOnce();

    vi.setSystemTime(now.getTime() + ASSIGNMENT_CACHE_MS);
    await upcoming();
    expect(load).toHaveBeenCalledTimes(2);

    await upcoming(now, true);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('shares a failed load across callers and retries after the common cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const error = new Error('WebClass offline');
    const assignment = { course: 'プログラミング', title: '課題', deadline: now.getTime() + 60_000 };
    const load = vi.fn().mockRejectedValueOnce(error).mockResolvedValue([assignment]);
    const upcoming = createAssignmentService(load);

    await expect(upcoming(now)).rejects.toBe(error);
    await expect(upcoming(now)).rejects.toBe(error);
    await expect(upcoming(now, true)).rejects.toBe(error);
    expect(load).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    await expect(upcoming(now)).rejects.toBe(error);
    expect(load).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(1);
    await expect(upcoming(now)).resolves.toEqual([assignment]);
    await expect(upcoming(now)).resolves.toEqual([assignment]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps a fresh successful result available during a failed forced refresh', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const error = new Error('WebClass session expired');
    const assignment = { course: 'プログラミング', title: '課題', deadline: now.getTime() + 60_000 };
    const load = vi.fn().mockResolvedValueOnce([assignment]).mockRejectedValue(error);
    const upcoming = createAssignmentService(load);

    await expect(upcoming(now)).resolves.toEqual([assignment]);
    await expect(upcoming(now, true)).rejects.toBe(error);
    await expect(upcoming(now)).resolves.toEqual([assignment]);
    await expect(upcoming(now, true)).rejects.toBe(error);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('WebClass readList error branches', () => {
  it.each([401, 403])('reports an expired session on HTTP %i', async (status) => {
    const get = vi.fn().mockResolvedValue({ status: () => status, ok: () => false });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).rejects.toThrow('WebClass のセッションが無効です');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports the HTTP status for a server error that is not an auth failure', async () => {
    const get = vi.fn().mockResolvedValue({
      status: () => 500,
      ok: () => false,
      headers: () => ({ 'content-type': 'application/json' }),
    });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).rejects.toThrow('WebClass が HTTP 500 を返しました');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports a schema failure when the courses payload changes shape', async () => {
    const get = vi.fn(async (href: string) => {
      const url = new URL(href);
      if (url.pathname.endsWith('/courses')) {
        return jsonResponse([{ group_id: 123, group_name: '' }]);
      }
      return jsonResponse([]);
    });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).rejects.toThrow('WebClass の応答形式が変わったため');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports a connection failure when the request itself throws', async () => {
    const get = vi.fn().mockRejectedValue(new Error('network down'));
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).rejects.toThrow('WebClass への接続に失敗しました');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports unreadable deadlines from a contents listing', async () => {
    const get = vi.fn(async (href: string) => {
      const url = new URL(href);
      if (url.pathname.endsWith('/courses')) {
        return jsonResponse([{ group_id: 'new', group_name: 'プログラミング', year: 2026 }]);
      }
      return jsonResponse([{ contents_name: '課題', end_date: '2026-11-30 25:00:00', hidden_content: false }]);
    });
    const dispose = vi.fn();
    vi.mocked(request.newContext).mockResolvedValue({ get, dispose } as unknown as RequestContext);

    await expect(createAssignmentService()(now)).rejects.toThrow('WebClass の締切日時を読み取れませんでした');
    expect(dispose).toHaveBeenCalledOnce();
  });
});
