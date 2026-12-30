// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import {
  signTc3Request,
  splitTencentText,
  TENCENT_VOICES,
  TencentCloudSpeechProvider,
  tencentVoiceId,
} from '@/services/tts/providers/tencent';
import {
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
} from '@/services/tts/providers/types';
import type { TencentTTSConfig } from '@/types/tencentTTS';

const config: TencentTTSConfig = {
  secretId: 'AKIDEXAMPLE',
  secretKey: 'test-secret-key',
  voiceType: 403011,
  updatedAt: 1,
};

const audioBody = (base64 = btoa(String.fromCharCode(1, 2, 3))) =>
  new Response(JSON.stringify({ Response: { Audio: base64, RequestId: 'req-1' } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const errorBody = (code: string, status = 200) =>
  new Response(
    JSON.stringify({ Response: { Error: { Code: code, Message: code }, RequestId: 'req-1' } }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );

const req = (voice: string, text = '你好，这是一段测试语音。') => ({
  lang: 'zh',
  text,
  voice,
  pitch: 1,
});

describe('TencentCloudSpeechProvider', () => {
  let provider: TencentCloudSpeechProvider;

  beforeEach(() => {
    fetchMock.mockReset();
    provider = new TencentCloudSpeechProvider(() => config);
  });

  it('lists the verified supernormal voices, with 云嘉瑜 as default', async () => {
    const voices = await provider.getAllVoices();
    expect(voices.length).toBeGreaterThanOrEqual(37);
    const jiayu = voices.find((voice) => voice.id === tencentVoiceId(403011));
    expect(jiayu?.name).toBe('云嘉瑜');
    expect(voices.find((voice) => voice.id === tencentVoiceId(403012))?.name).toBe('云嘉辉');
    expect(TENCENT_VOICES.map((voice) => voice.id)).toEqual([
      ...new Set(TENCENT_VOICES.map((voice) => voice.id)),
    ]);
    expect(provider.pickDefaultVoice(voices)).toBe(tencentVoiceId(403011));
  });

  it('is unavailable without credentials', async () => {
    const unconfigured = new TencentCloudSpeechProvider(() => null);
    expect(await unconfigured.init()).toBe(false);
    expect(await unconfigured.getAllVoices()).toEqual([]);
    await expect(unconfigured.synthesize(req(tencentVoiceId(403011)), new AbortController().signal)).rejects.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
  });

  it('synthesizes one sentence with TC3 auth and returns MP3 bytes', async () => {
    fetchMock.mockResolvedValueOnce(audioBody());
    const result = await provider.synthesize(req(tencentVoiceId(403011)), new AbortController().signal);
    expect(new Uint8Array(result.audio)).toEqual(new Uint8Array([1, 2, 3]));
    expect(result.boundaries).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://tts.tencentcloudapi.com/');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-TC-Action']).toBe('TextToVoice');
    expect(headers['X-TC-Version']).toBe('2019-08-23');
    expect(headers['Authorization']).toMatch(
      /^TC3-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{4}-\d{2}-\d{2}\/tts\/tc3_request, SignedHeaders=content-type;host;x-tc-action;x-tc-timestamp;x-tc-version, Signature=[0-9a-f]{64}$/,
    );
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ VoiceType: 403011, ModelType: 1, Codec: 'mp3', SampleRate: 16000 });
    // TextToVoice requires SessionId; omitting it fails with MissingParameter.
    expect(typeof body['SessionId']).toBe('string');
    expect((body['SessionId'] as string).length).toBeGreaterThan(0);
  });

  it('uses a different SessionId for each request part', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(audioBody()));
    const longText = '这是一个很长的句子。'.repeat(40);
    await provider.synthesize(req(tencentVoiceId(403011), longText), new AbortController().signal);
    const sessionIds = fetchMock.mock.calls.map(
      ([, init]) => (JSON.parse((init as RequestInit).body as string) as { SessionId: string }).SessionId,
    );
    expect(new Set(sessionIds).size).toBe(sessionIds.length);
  });

  it('splits over-long text into several calls instead of failing', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(audioBody()));
    const longText = '这是一个很长的句子。'.repeat(40);
    const result = await provider.synthesize(
      req(tencentVoiceId(403011), longText),
      new AbortController().signal,
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new Uint8Array(result.audio).length).toBe(9);
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      const body = JSON.parse(init.body as string) as { Text: string };
      expect(body.Text.length).toBeLessThanOrEqual(140);
    }
  });

  it('maps auth failures to fatal, rate limits to transient, bad voices to permanent', async () => {
    fetchMock.mockResolvedValueOnce(errorBody('AuthFailure.SignatureFailure'));
    await expect(
      provider.synthesize(req(tencentVoiceId(403011)), new AbortController().signal),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    fetchMock.mockResolvedValueOnce(errorBody('RequestLimitExceeded'));
    await expect(
      provider.synthesize(req(tencentVoiceId(403011)), new AbortController().signal),
    ).rejects.toThrow('RequestLimitExceeded');

    fetchMock.mockResolvedValueOnce(new Response('denied', { status: 403 }));
    await expect(
      provider.synthesize(req(tencentVoiceId(403011)), new AbortController().signal),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    await expect(
      provider.synthesize(req(tencentVoiceId(999999)), new AbortController().signal),
    ).rejects.toBeInstanceOf(SpeechSynthesisPermanentError);
  });
});

describe('signTc3Request', () => {
  it('is deterministic and changes with the payload', async () => {
    const first = await signTc3Request('AKIDEXAMPLE', 'test-secret-key', '{"Text":"你好"}', 1700000000);
    const second = await signTc3Request('AKIDEXAMPLE', 'test-secret-key', '{"Text":"你好"}', 1700000000);
    expect(first.authorization).toBe(second.authorization);
    const other = await signTc3Request('AKIDEXAMPLE', 'test-secret-key', '{"Text":"再见"}', 1700000000);
    expect(other.authorization).not.toBe(first.authorization);
    expect(first.authorization).toMatch(/Credential=AKIDEXAMPLE\/2023-11-14\/tts\/tc3_request/);
  });
});

describe('splitTencentText', () => {
  it('keeps short text whole and packs short sentences to the limit', () => {
    expect(splitTencentText('你好。')).toEqual(['你好。']);
    const packed = splitTencentText('短句。'.repeat(60));
    expect(packed.length).toBeGreaterThan(1);
    for (const part of packed) expect(part.length).toBeLessThanOrEqual(140);
    expect(packed.join('')).toBe('短句。'.repeat(60));
  });

  it('hard-splits a single over-long sentence', () => {
    const parts = splitTencentText('啊'.repeat(300));
    expect(parts).toHaveLength(3);
    expect(parts.every((part) => part.length <= 140)).toBe(true);
    expect(parts.join('')).toBe('啊'.repeat(300));
  });

  it('allows 500 letters for Latin-only text', () => {
    const parts = splitTencentText(`${'word '.repeat(150)}end.`);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 500)).toBe(true);
    expect(parts.join('')).toBe(`${'word '.repeat(150)}end.`);
  });
});
