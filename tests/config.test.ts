import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configSchema, getConfig, parseExcludedForumIds } from '../src/config.js';

const environment = {
  DISCORD_TOKEN: 'test',
  GUILD_ID: 'guild',
  CATEGORY_ID: 'category',
};

describe('configSchema', () => {
  it('applies defaults for optional settings', () => {
    expect(configSchema.parse(environment)).toMatchObject({
      EXCLUDED_FORUM_IDS: '',
      FORUM_INACTIVE_DAYS: 21,
      WEBCLASS_ENABLED: false,
      PORT: 8080,
      TZ: 'Asia/Tokyo',
    });
  });

  it('coerces and validates PORT', () => {
    expect(configSchema.parse({ ...environment, PORT: '65535' }).PORT).toBe(65535);
    expect(configSchema.parse(environment).PORT).toBe(8080);
  });

  it.each(['', ' ', '0', '-1', '8080.5', '65536'])('rejects invalid port %j', (PORT) => {
    expect(configSchema.safeParse({ ...environment, PORT }).success).toBe(false);
  });

  it('requires an explicit opt-in for WebClass', () => {
    expect(configSchema.parse(environment).WEBCLASS_ENABLED).toBe(false);
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: 'true' }).WEBCLASS_ENABLED).toBe(true);
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: 'false' }).WEBCLASS_ENABLED).toBe(false);
    expect(configSchema.safeParse({ ...environment, WEBCLASS_ENABLED: 'typo' }).success).toBe(false);
  });

  it('accepts WEBCLASS_ENABLED regardless of case or surrounding whitespace', () => {
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: 'True' }).WEBCLASS_ENABLED).toBe(true);
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: 'TRUE' }).WEBCLASS_ENABLED).toBe(true);
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: 'False' }).WEBCLASS_ENABLED).toBe(false);
    expect(configSchema.parse({ ...environment, WEBCLASS_ENABLED: ' FALSE ' }).WEBCLASS_ENABLED).toBe(false);
    expect(configSchema.safeParse({ ...environment, WEBCLASS_ENABLED: 'Yes' }).success).toBe(false);
  });

  it('requires a positive integer for FORUM_INACTIVE_DAYS', () => {
    expect(configSchema.parse({ ...environment, FORUM_INACTIVE_DAYS: '30' }).FORUM_INACTIVE_DAYS).toBe(30);
    expect(configSchema.safeParse({ ...environment, FORUM_INACTIVE_DAYS: '0' }).success).toBe(false);
    expect(configSchema.safeParse({ ...environment, FORUM_INACTIVE_DAYS: '2.5' }).success).toBe(false);
  });

  it('requires DISCORD_TOKEN, GUILD_ID and CATEGORY_ID', () => {
    const result = configSchema.safeParse({ EXCLUDED_FORUM_IDS: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const missing = result.error.issues.map(({ path }) => path.join('.'));
      expect(missing).toEqual(
        expect.arrayContaining(['DISCORD_TOKEN', 'GUILD_ID', 'CATEGORY_ID'])
      );
    }
  });
});

describe('parseExcludedForumIds', () => {
  it('trims ids and drops empty entries', () => {
    expect(parseExcludedForumIds('a, b,,')).toEqual(['a', 'b']);
    expect(parseExcludedForumIds(' id-1 ,id-2 ')).toEqual(['id-1', 'id-2']);
  });

  it('returns an empty list for blank input', () => {
    expect(parseExcludedForumIds('')).toEqual([]);
    expect(parseExcludedForumIds(', ,')).toEqual([]);
  });
});

describe('getConfig', () => {
  const managedKeys = ['DISCORD_TOKEN', 'GUILD_ID', 'CATEGORY_ID', 'EXCLUDED_FORUM_IDS'];
  const savedValues = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of managedKeys) savedValues.set(key, process.env[key]);
  });

  afterEach(() => {
    for (const [key, value] of savedValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('reports every invalid environment variable and then parses and caches a valid environment', () => {
    process.env.DISCORD_TOKEN = '';
    delete process.env.GUILD_ID;
    delete process.env.CATEGORY_ID;
    expect(getConfig).toThrow(/Environment configuration error: /);
    expect(getConfig).toThrow(/DISCORD_TOKEN: DISCORD_TOKEN is required/);
    for (const key of ['GUILD_ID', 'CATEGORY_ID']) {
      expect(getConfig).toThrow(new RegExp(`${key}:`));
    }

    Object.assign(process.env, environment);
    const first = getConfig();
    expect(first).toMatchObject(environment);
    // The parsed config is cached: further calls ignore the environment.
    delete process.env.DISCORD_TOKEN;
    expect(getConfig()).toBe(first);
  });
});
