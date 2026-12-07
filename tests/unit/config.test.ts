import { afterEach, describe, expect, test, vi } from 'vitest';
import { getConfig } from '../../src/config';

describe('getConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('throws a clear error when the Supabase URL is missing', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    expect(() => getConfig()).toThrow('Missing VITE_SUPABASE_URL');
  });

  test('throws a clear error when the Supabase anon key is missing', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    expect(() => getConfig()).toThrow('Missing VITE_SUPABASE_ANON_KEY');
  });

  test('returns both values when set', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    expect(getConfig()).toEqual({
      supabaseUrl: 'http://127.0.0.1:54321',
      supabaseAnonKey: 'anon',
    });
  });
});
