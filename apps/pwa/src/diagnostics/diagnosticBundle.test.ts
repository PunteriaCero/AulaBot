import { describe, expect, it } from 'vitest';
import {
  appendDiagnosticLogEntry,
  createDiagnosticBundle,
  MAX_DIAGNOSTIC_COMMUNICATION_ENTRIES,
  MAX_DIAGNOSTIC_LOG_ENTRIES,
  type DiagnosticCommunicationEntry,
  type DiagnosticLogEntry,
} from './diagnosticBundle';

describe('diagnostic bundle', () => {
  it('keeps bounded logs and recent communication events while redacting sensitive data', () => {
    const logs: DiagnosticLogEntry[] = [{
      timestamp: '2025-01-01T00:00:00.000Z',
      severity: 'error',
      source: 'application',
      message: '{"password":"web-secret","error":"busy"}',
    }];
    const communication: DiagnosticCommunicationEntry[] = Array.from({ length: 105 }, (_, index) => ({
      timestamp: `2025-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
      direction: index % 2 === 0 ? 'sent' : 'received',
      message: index === 104
        ? '{"cmd":"get_config","config":{"device":{"wifi":{"ssid":"private-network","password":"wifi-secret"}}},"token":"comm-secret","pairingCode":"pairing-secret"}'
        : `event-${index}`,
    }));

    const bundle = JSON.parse(createDiagnosticBundle(logs, communication, {
      appVersion: '1.2.3',
      page: 'http://localhost:5173/',
      userAgent: 'test-browser',
      generatedAt: '2025-01-02T00:00:00.000Z',
    }));

    expect(bundle.format).toBe('aulabot-diagnostic-bundle');
    expect(bundle.browserLogs[0].message).toContain('[REDACTADA]');
    expect(bundle.browserLogs[0].message).not.toContain('web-secret');
    expect(bundle.communicationHistory).toHaveLength(MAX_DIAGNOSTIC_COMMUNICATION_ENTRIES + 3);
    expect(bundle.communicationHistory.slice(0, 4).map((entry: { message: string }) => entry.message))
      .toEqual(['event-0', 'event-2', 'event-4', 'event-5']);
    expect(bundle.communicationHistory.at(-1).message).toContain('[REDACTADA]');
    expect(bundle.communicationHistory.at(-1).message).toContain('[OMITIDA]');
    expect(JSON.stringify(bundle)).not.toContain('wifi-secret');
    expect(JSON.stringify(bundle)).not.toContain('private-network');
    expect(JSON.stringify(bundle)).not.toContain('comm-secret');
    expect(JSON.stringify(bundle)).not.toContain('pairing-secret');
  });

  it('conserva la orden enviada aunque un ciclo de reinicios llene el historial (issue #34)', () => {
    const communication: DiagnosticCommunicationEntry[] = [
      { timestamp: 't0', direction: 'sent', message: '{"cmd":"ping","requestId":1}' },
      ...Array.from({ length: 150 }, (_, index) => ({
        timestamp: `t${index + 1}`,
        direction: 'received',
        message: index % 15 === 0 ? 'E BD: Brownout detector was triggered' : 'rst:0x3 (SW_RESET),boot:0x13',
      })),
    ];

    const bundle = JSON.parse(createDiagnosticBundle([], communication, {
      appVersion: '1.2.3',
      page: 'http://localhost:5173/',
      userAgent: 'test-browser',
    }));

    expect(bundle.communicationHistory[0]).toMatchObject({ direction: 'sent', message: '{"cmd":"ping","requestId":1}' });
    expect(bundle.communicationHistory).toHaveLength(MAX_DIAGNOSTIC_COMMUNICATION_ENTRIES + 1);
  });

  it('limits stored browser logs to the most recent entries', () => {
    const logs: DiagnosticLogEntry[] = Array.from({ length: MAX_DIAGNOSTIC_LOG_ENTRIES }, (_, index) => ({
      timestamp: `${index}`,
      severity: 'error',
      source: 'test',
      message: `error-${index}`,
    }));

    appendDiagnosticLogEntry(logs, {
      timestamp: 'newest',
      severity: 'error',
      source: 'test',
      message: 'password=secret',
    });

    expect(logs).toHaveLength(MAX_DIAGNOSTIC_LOG_ENTRIES);
    expect(logs[0].message).toBe('error-1');
    expect(logs.at(-1)?.message).toBe('password="[REDACTADA]"');
  });
});
