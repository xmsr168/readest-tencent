import React, { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { getTencentTTSConfig, saveTencentTTSConfig } from '@/services/tts/tencentConfig';
import { TENCENT_VOICES, TencentCloudSpeechProvider, tencentVoiceId } from '@/services/tts/providers/tencent';
import { DEFAULT_TENCENT_VOICE_TYPE, type TencentTTSConfig } from '@/types/tencentTTS';
import { BoxedList, SettingsInput, SettingsRow, SettingsSelect, SettingsSwitchRow } from './primitives';
import SubPageHeader from './SubPageHeader';

// Single Tencent Cloud TTS setup: the SecretId/SecretKey are typed once,
// saved only on this device (localStorage, never synced), and read aloud
// with the chosen voice. No premium gate: this is the user's own key.
const TencentTTSSettings: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const _ = useTranslation();
  const [config, setConfig] = useState<TencentTTSConfig>(
    () =>
      getTencentTTSConfig() ?? {
        secretId: '',
        secretKey: '',
        voiceType: DEFAULT_TENCENT_VOICE_TYPE,
        updatedAt: Date.now(),
      },
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [error, setError] = useState('');

  const update = (patch: Partial<TencentTTSConfig>) => {
    const next = { ...config, ...patch, updatedAt: Date.now() };
    setConfig(next);
    saveTencentTTSConfig(next);
  };

  const canTest = config.secretId.trim() !== '' && config.secretKey.trim() !== '';

  // Speaks a short sample with the chosen voice, straight from this device.
  const handleTest = async () => {
    setTesting(true);
    setTestResult('');
    setError('');
    try {
      const provider = new TencentCloudSpeechProvider(() => config);
      const { audio } = await provider.synthesize(
        {
          lang: 'zh',
          text: _('Hello! This is how this voice sounds.'),
          voice: tencentVoiceId(config.voiceType ?? DEFAULT_TENCENT_VOICE_TYPE),
          pitch: 1,
        },
        new AbortController().signal,
      );
      const url = URL.createObjectURL(new Blob([audio], { type: 'audio/mpeg' }));
      const player = new Audio(url);
      player.onended = () => URL.revokeObjectURL(url);
      await player.play();
      setTestResult(_('Test succeeded.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('TTS')}
        currentLabel={_('Tencent Cloud')}
        description={_(
          'Read aloud with Tencent Cloud TTS voices, such as 云嘉瑜 and 云嘉辉. Your key stays on this device and is never synced.',
        )}
        onBack={onBack}
      />
      <BoxedList title={_('Tencent Cloud')} cardClassName='overflow-hidden'>
        <SettingsSwitchRow
          label={_('Enable Tencent Cloud')}
          checked={!config.disabled}
          onChange={() => update({ disabled: !config.disabled })}
          data-setting-id='settings.tts.tencent.enabled'
        />
        <SettingsRow label={_('SecretId')} data-setting-id='settings.tts.tencent.secretId'>
          <SettingsInput
            type='text'
            value={config.secretId}
            placeholder='AKID…'
            disabled={config.disabled}
            onChange={(e) => update({ secretId: e.target.value })}
            aria-label={_('SecretId')}
          />
        </SettingsRow>
        <SettingsRow label={_('SecretKey')} data-setting-id='settings.tts.tencent.secretKey'>
          <SettingsInput
            type='password'
            value={config.secretKey}
            disabled={config.disabled}
            onChange={(e) => update({ secretKey: e.target.value })}
            aria-label={_('SecretKey')}
          />
        </SettingsRow>
        <SettingsRow label={_('Voice')} data-setting-id='settings.tts.tencent.voice'>
          <SettingsSelect
            value={String(config.voiceType ?? DEFAULT_TENCENT_VOICE_TYPE)}
            onChange={(e) => update({ voiceType: Number(e.target.value) })}
            ariaLabel={_('Voice')}
            disabled={config.disabled}
            options={TENCENT_VOICES.map((voice) => ({
              value: String(voice.id),
              label: voice.name,
            }))}
          />
        </SettingsRow>
      </BoxedList>
      <div className='grid grid-cols-1'>
        <button
          type='button'
          className='btn btn-contrast'
          onClick={handleTest}
          disabled={!canTest || config.disabled || testing}
        >
          {testing ? _('Testing…') : _('Test')}
        </button>
      </div>
      {testResult && <p className='settings-content px-4 text-success'>{testResult}</p>}
      {error && <p className='settings-content px-4 text-error'>{error}</p>}
    </div>
  );
};

export default TencentTTSSettings;
