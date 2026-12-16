export async function initializeApplicationInsights(
  connectionString = import.meta.env.VITE_APPLICATIONINSIGHTS_CONNECTION_STRING,
): Promise<void> {
  if (!connectionString?.trim()) return;

  const { ApplicationInsights } = await import('@microsoft/applicationinsights-web');
  const applicationInsights = new ApplicationInsights({
    config: {
      connectionString,
      disableAjaxTracking: true,
      disableCookiesUsage: true,
      disableExceptionTracking: true,
      disableFetchTracking: true,
      enableAutoRouteTracking: false,
    },
  });

  applicationInsights.loadAppInsights();
  applicationInsights.trackPageView({
    name: 'AulaBot',
    uri: `${window.location.origin}${window.location.pathname}`,
  });

  window.addEventListener('error', () => {
    applicationInsights.trackException(
      { exception: new Error('Client-side error'), severityLevel: 3 },
      { source: 'window.error' },
    );
  });
  window.addEventListener('unhandledrejection', () => {
    applicationInsights.trackException(
      { exception: new Error('Client-side error'), severityLevel: 3 },
      { source: 'unhandledrejection' },
    );
  });
}
