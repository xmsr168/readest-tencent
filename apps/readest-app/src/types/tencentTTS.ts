/**
 * Tencent Cloud TTS (TextToVoice) configuration, stored only on this device.
 * Unlike CustomTTSService it is never synced: the SecretKey must not leave
 * the device it was typed on.
 */
export interface TencentTTSConfig {
  secretId: string;
  secretKey: string;
  /** Tencent VoiceType id, e.g. 403011 (云嘉瑜). Defaults to 403011. */
  voiceType?: number;
  disabled?: boolean;
  updatedAt: number;
}

/** 云嘉瑜 — 情感解说女声，超自然大模型 2.0 音色. */
export const DEFAULT_TENCENT_VOICE_TYPE = 403011;
