import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { desktopBuilderConfig, macEntitlements } from '../../apps/desktop/electron-builder.config.mjs';

it('declares the macOS microphone and speech recognition uses in the packaged app', () => {
  const { mac } = desktopBuilderConfig({ electronDist: '/electron', platform: 'darwin', arch: 'arm64', sign: true });
  expect(mac.extendInfo.NSMicrophoneUsageDescription).toMatch(/microphone/);
  expect(mac.extendInfo.NSSpeechRecognitionUsageDescription).toMatch(/on this Mac/);
  expect(mac.entitlements).toBe(macEntitlements);
  expect(readFileSync(macEntitlements, 'utf8')).toContain('<key>com.apple.security.device.audio-input</key>');
});
