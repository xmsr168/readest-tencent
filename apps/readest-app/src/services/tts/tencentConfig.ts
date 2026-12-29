import type { TencentTTSConfig } from '@/types/tencentTTS';

// Device-local only: the SecretKey is never synced or written to the repo.
// Mirrors the saved-voices pattern in providers/openaiCompatible.ts.
const STORAGE_KEY = 'readest-tencent-tts-config';

const hasStorage = (): boolean => {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
};

export const getTencentTTSConfig = (): TencentTTSConfig | null => {
  if (!hasStorage()) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TencentTTSConfig>;
    if (typeof parsed.secretId !== 'string' || typeof parsed.secretKey !== 'string') return null;
    return parsed as TencentTTSConfig;
  } catch {
    return null;
  }
};

export const saveTencentTTSConfig = (config: TencentTTSConfig): void => {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // No storage here: the config just isn't remembered.
  }
};

export const clearTencentTTSConfig = (): void => {
  if (!hasStorage()) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Already gone.
  }
};

/** The config Read Aloud may use: present, enabled, and keyed. */
export const getEnabledTencentTTSConfig = (): TencentTTSConfig | null => {
  const config = getTencentTTSConfig();
  if (!config || config.disabled) return null;
  if (!config.secretId.trim() || !config.secretKey.trim()) return null;
  return config;
};
