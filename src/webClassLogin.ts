import { signInToWebClass, WebClassError } from './services/webClass.js';

export async function runLoginScript(): Promise<void> {
  console.log('開いた Chrome で学校の Microsoft アカウントにサインインしてください。');
  try {
    await signInToWebClass(true);
    console.log('WebClass のログインが完了しました。');
  } catch (error: unknown) {
    console.error(error instanceof WebClassError
      ? error.message
      : 'WebClass のログインに失敗しました。Google Chrome とブラウザのログイン状態を確認してください。');
    process.exitCode = 1;
  }
}

/** Runs the login script only when executed directly (`npm run webclass:login`). */
export function isDirectExecution(): boolean {
  // tsx runs this file as ESM with a tsx-specific loader in the main module.
  const loader = process.execArgv.find((arg) => arg.includes('tsx'));
  return loader !== undefined;
}

if (isDirectExecution()) {
  void runLoginScript();
}

