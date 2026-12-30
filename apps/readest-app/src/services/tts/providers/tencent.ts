// Tencent Cloud TTS (TextToVoice) as a SpeechProvider.
//
// The voice list is built in: Tencent Cloud has no "list voices" API, so the
// table below is the official voice list (docs, updated 2026-12-15). Tencent
// Cloud returns no word timings, so highlighting degrades to sentences, like
// the OpenAI-compatible provider. TextToVoice takes at most 150 Chinese
// characters (500 Latin letters) per call, so synthesize() splits longer
// text itself and plays the parts in order.

import { getAIFetch } from '@/services/ai/utils/httpFetch';
import type { TencentTTSConfig } from '@/types/tencentTTS';
import { DEFAULT_TENCENT_VOICE_TYPE } from '@/types/tencentTTS';
import { MULTILINGUAL_LANG, type TTSVoice, type TTSVoicesGroup } from '../types';
import {
  type SpeechProvider,
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from './types';

export const TENCENT_TTS_PROVIDER_ID = 'tencent-tts';

const TENCENT_TTS_HOST = 'tts.tencentcloudapi.com';
const TENCENT_TTS_URL = `https://${TENCENT_TTS_HOST}/`;
const TENCENT_TTS_SERVICE = 'tts';
const TENCENT_TTS_ACTION = 'TextToVoice';
const TENCENT_TTS_VERSION = '2019-08-23';
const TENCENT_TTS_REGION = 'ap-guangzhou';

// TextToVoice requires SessionId; the docs recommend a uuid per request.
const newSessionId = (): string =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// TextToVoice's per-call limit; synthesize() stays under it with room to
// spare so a sentence ending in punctuation never trips TextTooLong.
const MAX_CHINESE_CHARS = 140;
const MAX_LATIN_CHARS = 500;

const FATAL_STATUSES = new Set([401, 403, 404]);
const TRANSIENT_STATUSES = new Set([408, 409, 425, 429]);

interface TencentVoiceDef {
  id: number;
  name: string;
  gender?: 'female' | 'male';
}

// 超自然大模型 2.0 音色 (402xxx/403xxx/404xxx) + 老一批超自然音色
// (502xxx). IDs verified against the official voice list on 2026-12-28.
export const TENCENT_VOICES: TencentVoiceDef[] = [
  { id: 402000, name: '云晓芙', gender: 'female' },
  { id: 402001, name: '云小团', gender: 'female' },
  { id: 402002, name: '云大围', gender: 'male' },
  { id: 403000, name: '云小朵' },
  { id: 403001, name: '云小和', gender: 'female' },
  { id: 403002, name: '云小帅', gender: 'male' },
  { id: 403003, name: '云小天', gender: 'male' },
  { id: 403004, name: '云大川', gender: 'male' },
  { id: 403005, name: '云雅琴', gender: 'female' },
  { id: 403006, name: 'YunMia', gender: 'female' },
  { id: 403007, name: 'YunLeo', gender: 'male' },
  { id: 403008, name: '云小洋' },
  { id: 403009, name: '云嘉尔', gender: 'male' },
  { id: 403010, name: '云嘉和', gender: 'male' },
  { id: 403011, name: '云嘉瑜', gender: 'female' },
  { id: 403012, name: '云嘉辉', gender: 'male' },
  { id: 403013, name: '云小璇', gender: 'female' },
  { id: 403014, name: '云佳洁', gender: 'female' },
  { id: 403015, name: '云大渊', gender: 'male' },
  { id: 403016, name: '云小驰', gender: 'male' },
  { id: 403017, name: '云嘉言', gender: 'female' },
  { id: 403018, name: '云佳宁', gender: 'female' },
  { id: 403019, name: '云小柚', gender: 'female' },
  { id: 403020, name: '云小灵', gender: 'female' },
  { id: 403021, name: '云大岩', gender: 'male' },
  { id: 403022, name: '云小舟' },
  { id: 404000, name: '云佳妍（广）', gender: 'female' },
  { id: 404001, name: '云阿仁（广）', gender: 'male' },
  { id: 404002, name: '云佳妍（港）', gender: 'female' },
  { id: 404003, name: '云阿锦', gender: 'male' },
  { id: 404004, name: '云佳蓉', gender: 'female' },
  { id: 502001, name: '智小柔', gender: 'female' },
  { id: 502003, name: '智小敏', gender: 'female' },
  { id: 502004, name: '智小满', gender: 'female' },
  { id: 502005, name: '智小解', gender: 'male' },
  { id: 502006, name: '智小悟', gender: 'male' },
  { id: 502007, name: '智小虎', gender: 'male' },
];

export const tencentVoiceId = (voiceType: number) => `${TENCENT_TTS_PROVIDER_ID}:${voiceType}`;

const parseVoiceType = (voiceId: string): number | null => {
  const prefix = `${TENCENT_TTS_PROVIDER_ID}:`;
  if (!voiceId.startsWith(prefix)) return null;
  const id = Number(voiceId.slice(prefix.length));
  return Number.isInteger(id) && id > 0 ? id : null;
};

const hasCjk = (text: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(text);

// Split text into parts TextToVoice accepts, cutting only at sentence ends
// (。！？；……, . ! ? ; or a line break) and packing short sentences up to
// the limit. A single over-long sentence is hard-split at the limit.
export const splitTencentText = (text: string): string[] => {
  const limit = hasCjk(text) ? MAX_CHINESE_CHARS : MAX_LATIN_CHARS;
  const segments = text.match(/[^。！？；……\n.!?;]+[。！？；……\n.!?;]?/g) ?? [text];
  const parts: string[] = [];
  let current = '';
  const pushCurrent = () => {
    if (current) parts.push(current);
    current = '';
  };
  for (const segment of segments) {
    if (!segment) continue;
    if (current.length + segment.length <= limit) {
      current += segment;
      continue;
    }
    pushCurrent();
    if (segment.length <= limit) {
      current = segment;
      continue;
    }
    // One over-long sentence: hard-split, preferring a space for Latin text.
    let rest = segment;
    while (rest.length > limit) {
      let cut = limit;
      if (!hasCjk(rest)) {
        const space = rest.lastIndexOf(' ', limit);
        if (space > limit / 2) cut = space + 1;
      }
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  pushCurrent();
  return parts.length ? parts : [text];
};

const toHex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

const sha256Hex = async (data: string | Uint8Array): Promise<string> => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
};

const hmacSha256 = async (key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> => {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
};

// Tencent Cloud API 3.0 (TC3-HMAC-SHA256) signing for one request. Exported
// for tests: the same inputs must always give the same Authorization header.
export const signTc3Request = async (
  secretId: string,
  secretKey: string,
  payload: string,
  timestampSec: number,
): Promise<{ authorization: string; timestamp: string }> => {
  const date = new Date(timestampSec * 1000).toISOString().slice(0, 10);
  const credentialScope = `${date}/${TENCENT_TTS_SERVICE}/tc3_request`;
  const signedHeaders = 'content-type;host;x-tc-action;x-tc-timestamp;x-tc-version';
  const canonicalHeaders =
    'content-type:application/json; charset=utf-8\n' +
    `host:${TENCENT_TTS_HOST}\n` +
    `x-tc-action:${TENCENT_TTS_ACTION.toLowerCase()}\n` +
    `x-tc-timestamp:${timestampSec}\n` +
    `x-tc-version:${TENCENT_TTS_VERSION}\n`;
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    await sha256Hex(payload),
  ].join('\n');
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestampSec),
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');
  const secretDate = await hmacSha256(new TextEncoder().encode(`TC3${secretKey}`), date);
  const secretService = await hmacSha256(secretDate, TENCENT_TTS_SERVICE);
  const secretSigning = await hmacSha256(secretService, 'tc3_request');
  const signature = toHex(await hmacSha256(secretSigning, stringToSign));
  return {
    authorization:
      `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    timestamp: String(timestampSec),
  };
};

interface TencentErrorBody {
  Response?: {
    Error?: { Code?: string; Message?: string };
    Audio?: string;
    RequestId?: string;
  };
}

const errorCode = (body: TencentErrorBody | null): string | undefined =>
  body?.Response?.Error?.Code;

export class TencentCloudSpeechProvider implements SpeechProvider {
  readonly id = TENCENT_TTS_PROVIDER_ID;
  readonly label = '腾讯云';
  readonly cacheable = true;

  // `getConfig`: the device-local config, read on every call so edits apply
  // without restarting Read Aloud. Deliberately no premium gate: this is the
  // user's own key on their own device.
  constructor(readonly getConfig: () => TencentTTSConfig | null) {}

  async init(): Promise<boolean> {
    const config = this.getConfig();
    return !!config && !config.disabled && !!config.secretId.trim() && !!config.secretKey.trim();
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    if (!(await this.init())) return [];
    return TENCENT_VOICES.map((voice) => ({
      id: tencentVoiceId(voice.id),
      name: voice.name,
      literalName: true,
      lang: MULTILINGUAL_LANG,
      ...(voice.gender && { gender: voice.gender }),
    }));
  }

  pickDefaultVoice(voices: TTSVoice[]): string | undefined {
    const fallback = tencentVoiceId(DEFAULT_TENCENT_VOICE_TYPE);
    return voices.some((voice) => voice.id === fallback) ? fallback : undefined;
  }

  // One group for the picker: the voices speak Chinese and English, so they
  // are offered for every book language (groupProviderVoices only keeps
  // multilingual voices when the provider groups them itself).
  groupVoices(voices: TTSVoice[]): Omit<TTSVoicesGroup, 'disabled'>[] {
    return [{ id: this.id, name: this.label, literalName: true, voices }];
  }

  cacheScope(req: SpeechSynthesisRequest): string {
    // The voice already joins the cache key; the config (key/region) does not
    // change the audio, so nothing else belongs here.
    return JSON.stringify([req.voice]);
  }

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const config = this.getConfig();
    if (!config || !config.secretId.trim() || !config.secretKey.trim()) {
      throw new SpeechSynthesisPermanentError('Tencent TTS is not configured');
    }
    const voiceType = parseVoiceType(req.voice) ?? config.voiceType ?? DEFAULT_TENCENT_VOICE_TYPE;
    if (!TENCENT_VOICES.some((voice) => voice.id === voiceType)) {
      throw new SpeechSynthesisPermanentError(`Unknown Tencent voice: ${req.voice}`);
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const text = req.text.trim();
    if (!text) throw new SpeechSynthesisPermanentError('Empty text');
    // One over-long sentence is split here, not skipped: the buffered client
    // hands us whole sentences, and dropping one would lose a sentence.
    const parts = splitTencentText(text);
    const audios: ArrayBuffer[] = [];
    for (const part of parts) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      audios.push(await this.#synthesizePart(config, part, voiceType, signal));
    }
    const total = audios.reduce((sum, audio) => sum + audio.byteLength, 0);
    const merged = new Uint8Array(total);
    let at = 0;
    for (const audio of audios) {
      merged.set(new Uint8Array(audio), at);
      at += audio.byteLength;
    }
    return { audio: merged.buffer, boundaries: [] };
  }

  async #synthesizePart(
    config: TencentTTSConfig,
    text: string,
    voiceType: number,
    signal: AbortSignal,
  ): Promise<ArrayBuffer> {
    const payload = JSON.stringify({
      Text: text,
      // TextToVoice requires SessionId (returned verbatim); one per request.
      SessionId: newSessionId(),
      VoiceType: voiceType,
      ModelType: 1,
      Codec: 'mp3',
      SampleRate: 16000,
      PrimaryLanguage: hasCjk(text) ? 1 : 2,
    });
    const timestampSec = Math.floor(Date.now() / 1000);
    const { authorization, timestamp } = await signTc3Request(
      config.secretId,
      config.secretKey,
      payload,
      timestampSec,
    );
    // Follow the caller's signal only while the request is in flight.
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await getAIFetch()(TENCENT_TTS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: authorization,
          'X-TC-Action': TENCENT_TTS_ACTION,
          'X-TC-Timestamp': timestamp,
          'X-TC-Version': TENCENT_TTS_VERSION,
          'X-TC-Region': TENCENT_TTS_REGION,
        },
        body: payload,
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as TencentErrorBody | null;
      if (!res.ok) {
        const message = `Tencent TTS: HTTP ${res.status}${errorCode(body) ? ` ${errorCode(body)}` : ''}`;
        if (FATAL_STATUSES.has(res.status)) throw new SpeechSynthesisFatalError(message);
        if (res.status < 500 && !TRANSIENT_STATUSES.has(res.status)) {
          throw new SpeechSynthesisPermanentError(message);
        }
        throw new Error(message);
      }
      const code = errorCode(body);
      if (code) {
        const message = `Tencent TTS: ${code}`;
        if (code.startsWith('AuthFailure')) throw new SpeechSynthesisFatalError(message);
        if (code === 'RequestLimitExceeded' || code === 'InternalError') {
          throw new Error(message);
        }
        throw new SpeechSynthesisPermanentError(message);
      }
      const base64 = body?.Response?.Audio;
      if (!base64) throw new SpeechSynthesisPermanentError('Tencent TTS returned no audio');
      const binary = atob(base64);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      if (!bytes.length) throw new SpeechSynthesisPermanentError('Tencent TTS returned no audio');
      return bytes.buffer;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
