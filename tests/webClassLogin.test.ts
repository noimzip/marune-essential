import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebClassError } from '../src/services/webClass.js';
import { isDirectExecution, runLoginScript } from '../src/webClassLogin.js';

vi.mock('../src/services/webClass.js', () => ({
  signInToWebClass: vi.fn(),
  WebClassError: class WebClassError extends Error {},
}));

const login = vi.mocked(
  (await import('../src/services/webClass.js')).signInToWebClass
);

afterEach(() => {
  vi.clearAllMocks();
});

describe('webClassLogin script', () => {
  it('signs in and reports success', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    login.mockResolvedValue(undefined);
    const previousExitCode = process.exitCode;

    try {
      await runLoginScript();

      expect(login).toHaveBeenCalledWith(true);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('ログインが完了しました'));
      expect(process.exitCode).toBeUndefined();
    } finally {
      process.exitCode = previousExitCode;
      log.mockRestore();
    }
  });

  it('prints the WebClass error and sets exit code 1', async () => {
    const error = new WebClassError('セッションが期限切れです');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    login.mockRejectedValue(error);
    const previousExitCode = process.exitCode;

    try {
      await runLoginScript();

      expect(errorSpy).toHaveBeenCalledWith('セッションが期限切れです');
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
      errorSpy.mockRestore();
    }
  });

  it('prints the generic guidance for an unexpected failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    login.mockRejectedValue(new Error('Chrome not found'));
    const previousExitCode = process.exitCode;

    try {
      await runLoginScript();

      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Google Chrome'));
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
      errorSpy.mockRestore();
    }
  });
});

describe('isDirectExecution', () => {
  it('is false when the entrypoint is imported as a module', () => {
    // Under Vitest argv[1] is the vitest binary, never this file.
    expect(isDirectExecution()).toBe(false);
  });
});
