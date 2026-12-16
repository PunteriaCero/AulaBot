import { redactDiagnosticText } from './diagnosticBundle';

const MAX_ERROR_LENGTH = 320;
const MAX_USER_AGENT_LENGTH = 180;

export interface GitHubIssueSummary {
  latestError: string;
  errorTimestamp: string;
  appVersion: string;
  userAgent: string;
}

function compactText(value: string, maxLength: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .replace(/`/g, "'");
}

export function createGitHubIssueUrl(summary: GitHubIssueSummary): string {
  const error = compactText(redactDiagnosticText(summary.latestError), MAX_ERROR_LENGTH);
  const title = error ? `Error en AulaBot: ${error.slice(0, 80)}` : 'Error en AulaBot';
  const body = [
    '## Resumen del error',
    '',
    '**Último error registrado:**',
    '```text',
    error || 'No hay detalles del error disponibles.',
    '```',
    `**Fecha del error:** ${compactText(summary.errorTimestamp, 40) || 'No disponible'}`,
    `**Versión de AulaBot:** ${compactText(summary.appVersion, 80) || 'No disponible'}`,
    `**Navegador:** ${compactText(summary.userAgent, MAX_USER_AGENT_LENGTH) || 'No disponible'}`,
    '',
    '## Adjuntar informe',
    '',
    'El informe JSON se descargó al pulsar «Reportar error». Adjunta ese archivo a este issue arrastrándolo al cuerpo del issue y revisa su contenido antes de publicarlo.',
  ].join('\n');

  const url = new URL('https://github.com/PunteriaCero/AulaBot/issues/new');
  url.searchParams.set('title', title);
  url.searchParams.set('body', body);
  url.searchParams.set('labels', 'bug');
  return url.toString();
}
