import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { appInsights } = vi.hoisted(() => ({
  appInsights: {
    loadAppInsights: vi.fn(),
    trackPageView: vi.fn(),
    trackException: vi.fn(),
  },
}));

vi.mock('@microsoft/applicationinsights-web', () => ({
  ApplicationInsights: vi.fn(() => appInsights),
}));

import { ApplicationInsights } from '@microsoft/applicationinsights-web';
import { initializeApplicationInsights } from './telemetry';

const eventListeners = new Map<string, EventListener>();

describe('initializeApplicationInsights', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventListeners.clear();
    vi.stubGlobal('window', {
      location: {
        origin: 'https://aulabot.example',
        pathname: '/robotica/',
        search: '?student=private',
        hash: '#project-private',
      },
      addEventListener: (type: string, listener: EventListener) => eventListeners.set(type, listener),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not initialize when there is no connection string', async () => {
    await initializeApplicationInsights('');

    expect(ApplicationInsights).not.toHaveBeenCalled();
  });

  it('tracks sanitized page views and technical errors without sending error details', async () => {
    await initializeApplicationInsights('InstrumentationKey=public-client-key');

    expect(ApplicationInsights).toHaveBeenCalledWith({
      config: {
        connectionString: 'InstrumentationKey=public-client-key',
        disableAjaxTracking: true,
        disableCookiesUsage: true,
        disableExceptionTracking: true,
        disableFetchTracking: true,
        enableAutoRouteTracking: false,
      },
    });
    expect(appInsights.loadAppInsights).toHaveBeenCalledOnce();
    expect(appInsights.trackPageView).toHaveBeenCalledWith({
      name: 'AulaBot',
      uri: 'https://aulabot.example/robotica/',
    });

    eventListeners.get('error')?.(new Event('error'));
    eventListeners.get('unhandledrejection')?.(new Event('unhandledrejection'));

    expect(appInsights.trackException).toHaveBeenNthCalledWith(
      1,
      {
        exception: expect.objectContaining({ message: 'Client-side error' }),
        severityLevel: 3,
      },
      { source: 'window.error' },
    );
    expect(appInsights.trackException).toHaveBeenNthCalledWith(
      2,
      {
        exception: expect.objectContaining({ message: 'Client-side error' }),
        severityLevel: 3,
      },
      { source: 'unhandledrejection' },
    );
  });
});
