import { describe, expect, it } from 'vitest';
import { createGitHubIssueUrl } from './githubIssue';

describe('createGitHubIssueUrl', () => {
  it('creates a short editable issue with diagnostic context and attachment instructions', () => {
    const url = new URL(
      createGitHubIssueUrl({
        latestError: 'Error al conectar con el dispositivo',
        errorTimestamp: '2026-12-15T20:00:00.000Z',
        appVersion: '1.2.3',
        userAgent: 'Example Browser',
      }),
    );

    expect(url.origin + url.pathname).toBe(
      'https://github.com/PunteriaCero/AulaBot/issues/new',
    );
    expect(url.searchParams.get('title')).toBe(
      'Error en AulaBot: Error al conectar con el dispositivo',
    );
    expect(url.searchParams.get('labels')).toBe('bug');
    const body = url.searchParams.get('body') ?? '';
    expect(body).toContain('Error al conectar con el dispositivo');
    expect(body).toContain('2026-12-15T20:00:00.000Z');
    expect(body).toContain('1.2.3');
    expect(body).toContain('Example Browser');
    expect(body).toContain('Adjunta ese archivo');
  });

  it('redacts sensitive values and bounds variable error and browser text', () => {
    const url = new URL(
      createGitHubIssueUrl({
        latestError: `token=secret ${'x'.repeat(1000)}`,
        errorTimestamp: '',
        appVersion: '1',
        userAgent: 'B'.repeat(1000),
      }),
    );
    const body = url.searchParams.get('body') ?? '';

    expect(body).not.toContain('token=secret');
    expect(body).not.toContain('x'.repeat(321));
    expect(body).not.toContain('B'.repeat(181));
    expect(body).toContain('No disponible');
    expect(url.toString().length).toBeLessThan(4000);
  });
});
