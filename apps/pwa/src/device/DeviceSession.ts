import { busyInfo, isBootEvent, type BootEvent } from '@aulabot/schema';
import { channelFor, type DiscardedLineReason } from '../transport/DeviceChannel';
import type { DeviceTransport } from '../transport/SerialTransport';

export const HEARTBEAT_INTERVAL_MS = 10_000;
const LEASE_RENEW_ATTEMPTS = 3;
const LEASE_RENEW_TIMEOUT_MS = 500;
const LEASE_RENEW_BACKOFF_MS = 200;

/**
 * - `none`: la sesión no tiene la concesión (aún no la pidió o el firmware no la soporta).
 * - `held`: la PWA posee la concesión y la renueva.
 * - `lost`: no se pudo renovar ni recuperar; el heartbeat sigue intentándolo.
 */
export type ControlState = 'none' | 'held' | 'lost';

export type SessionState =
  | { phase: 'idle' }
  | { phase: 'opening'; transport: DeviceTransport }
  | { phase: 'open'; transport: DeviceTransport; control: ControlState; bootId?: string };

export type SessionEvent =
  | { type: 'state'; state: SessionState }
  /** El cable o la red se perdió sin que la PWA lo pidiera. */
  | { type: 'disconnected'; transport: DeviceTransport }
  /** La placa se reinició (brownout, botón EN, watchdog…) durante la sesión. */
  | { type: 'rebooted'; transport: DeviceTransport; boot: BootEvent }
  | { type: 'control-lost'; transport: DeviceTransport; error: unknown }
  | { type: 'control-restored'; transport: DeviceTransport }
  | { type: 'discarded-line'; transport: DeviceTransport; line: string; reason: DiscardedLineReason };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Dueño único del ciclo de vida de la conexión con una placa: transporte, cola de órdenes,
 * concesión de control, heartbeat y reacción a reinicios o desconexiones.
 * La UI solo lee su estado y se suscribe a sus eventos.
 */
export class DeviceSession {
  private current: SessionState = { phase: 'idle' };
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private queue: Promise<void> = Promise.resolve();
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private renewing: Promise<void> | undefined;
  private pendingCleanup: Promise<void> = Promise.resolve();
  private generation = 0;
  /** Exige `requestId` en las respuestas (firmware con protocolo confirmado). */
  strictCorrelation = false;

  get state(): SessionState {
    return this.current;
  }

  /** Transporte abierto, o `undefined` si no hay una sesión utilizable. */
  get transport(): DeviceTransport | undefined {
    return this.current.phase === 'open' ? this.current.transport : undefined;
  }

  get control(): ControlState {
    return this.current.phase === 'open' ? this.current.control : 'none';
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Abre el transporte. Si falla, la sesión vuelve a `idle` y el error se propaga. */
  async open(transport: DeviceTransport): Promise<void> {
    if (this.current.phase !== 'idle') await this.close().catch(() => undefined);
    await this.pendingCleanup;
    const generation = ++this.generation;
    this.strictCorrelation = false;
    this.setState({ phase: 'opening', transport });
    transport.onDisconnect(() => this.handleLostTransport(transport, generation));
    transport.onEvent((event) => {
      if (isBootEvent(event)) this.handleBoot(transport, generation, event);
    });
    channelFor(transport).onDiscardedLine((line, reason) => {
      if (this.isCurrent(transport, generation)) this.emit({ type: 'discarded-line', transport, line, reason });
    });
    try {
      await transport.connect();
    } catch (error) {
      if (this.isCurrent(transport, generation)) this.setState({ phase: 'idle' });
      throw error;
    }
    if (!this.isCurrent(transport, generation)) throw new Error('not_connected');
    this.setState({ phase: 'open', transport, control: 'none' });
  }

  /** Envía una orden por la cola de la sesión; falla con `not_connected` si la sesión cambió. */
  request(
    command: Record<string, unknown>,
    timeoutMs = 2000,
    expected: DeviceTransport | undefined = this.transport,
  ): Promise<Record<string, unknown>> {
    return this.enqueue((transport) => this.send(transport, command, timeoutMs), expected);
  }

  /**
   * Ejecuta varias órdenes sin que otras se intercalen; dentro de la operación usar `send`.
   * `expected` hace fallar la operación si, al llegar su turno, la sesión ya es otra.
   */
  enqueue<T>(
    operation: (transport: DeviceTransport) => Promise<T>,
    expected: DeviceTransport | undefined = this.transport,
  ): Promise<T> {
    const run = this.queue.then(() => {
      const transport = this.transport;
      if (!transport || !expected || transport !== expected) throw new Error('not_connected');
      return operation(transport);
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Envío directo; solo debe usarse dentro de `enqueue`. */
  send(transport: DeviceTransport, command: Record<string, unknown>, timeoutMs = 2000): Promise<Record<string, unknown>> {
    if (this.transport !== transport) return Promise.reject(new Error('not_connected'));
    return channelFor(transport).request(command, { timeoutMs, requireRequestId: this.strictCorrelation });
  }

  /**
   * Reclama la concesión de control y devuelve la respuesta del firmware para que la UI decida
   * (p. ej. ofrecer `force` si otro controlador la tiene). Con éxito, inicia el heartbeat.
   */
  async claimControl(force = false): Promise<Record<string, unknown>> {
    const transport = this.transport;
    const response = await this.request(force ? { cmd: 'claim_control', force: true } : { cmd: 'claim_control' });
    if (response.ok === true && transport && this.transport === transport) {
      this.updateOpen({ control: 'held' });
      this.startHeartbeat(transport);
    }
    return response;
  }

  /** Cierre pedido por la PWA: libera el control si lo tiene y cierra el transporte. */
  async close(): Promise<void> {
    const state = this.current;
    if (state.phase === 'idle') return;
    const { transport } = state;
    this.stopHeartbeat();
    let releaseError: unknown;
    if (state.phase === 'open' && state.control === 'held') {
      try {
        const response = await this.request({ cmd: 'release_control' }, 2000, transport);
        if (response.ok !== true) throw new Error('No se pudo liberar el control del ESP32.');
      } catch (error) {
        releaseError = error;
      }
    }
    if (this.current.phase !== 'idle' && this.current.transport === transport) {
      this.generation += 1;
      this.setState({ phase: 'idle' });
      this.pendingCleanup = transport.disconnect();
    }
    try {
      await this.pendingCleanup;
    } finally {
      this.pendingCleanup = Promise.resolve();
    }
    if (releaseError) throw asError(releaseError);
  }

  /** Renueva la concesión; si venció (p. ej. tras un reinicio) la vuelve a reclamar. */
  renewControl(): Promise<void> {
    const transport = this.transport;
    if (!transport) return Promise.reject(new Error('not_connected'));
    this.renewing ??= this.renewLease(transport).finally(() => {
      this.renewing = undefined;
    });
    return this.renewing;
  }

  /** Registra el `bootId` informado por `get_status` para distinguir reinicios posteriores. */
  rememberBootId(bootId: unknown): void {
    if (typeof bootId === 'string' && bootId) this.updateOpen({ bootId });
  }

  private async renewLease(transport: DeviceTransport): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < LEASE_RENEW_ATTEMPTS; attempt += 1) {
      if (this.transport !== transport) return;
      try {
        const heartbeat = await this.request({ cmd: 'heartbeat' }, LEASE_RENEW_TIMEOUT_MS, transport);
        if (heartbeat.ok === true) return this.markControlHeld(transport);
        if (heartbeat.error !== 'control_lease_expired') {
          throw new Error(String(heartbeat.error ?? 'control_lease_expired'));
        }
        const claim = await this.request({ cmd: 'claim_control' }, LEASE_RENEW_TIMEOUT_MS, transport);
        if (claim.ok === true) return this.markControlHeld(transport);
        throw new Error(busyInfo(claim)?.scope === 'control'
          ? 'control_busy'
          : String(claim.error ?? 'control_lease_expired'));
      } catch (error) {
        lastError = error;
        if (attempt + 1 < LEASE_RENEW_ATTEMPTS) await delay(LEASE_RENEW_BACKOFF_MS);
      }
    }
    if (this.transport !== transport) return;
    if (this.control !== 'lost') {
      this.updateOpen({ control: 'lost' });
      this.emit({ type: 'control-lost', transport, error: lastError });
    }
    throw asError(lastError);
  }

  private markControlHeld(transport: DeviceTransport): void {
    if (this.current.phase !== 'open' || this.current.transport !== transport) return;
    const wasLost = this.current.control === 'lost';
    this.updateOpen({ control: 'held' });
    if (wasLost) this.emit({ type: 'control-restored', transport });
  }

  private startHeartbeat(transport: DeviceTransport): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.transport !== transport) return this.stopHeartbeat();
      void this.renewControl().catch(() => undefined);
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private handleBoot(transport: DeviceTransport, generation: number, boot: BootEvent): void {
    if (!this.isCurrent(transport, generation) || this.current.phase !== 'open') return;
    const { bootId, control } = this.current;
    if (boot.bootId && bootId === boot.bootId) return;
    this.updateOpen({ bootId: boot.bootId });
    this.emit({ type: 'rebooted', transport, boot });
    // El reinicio borra la concesión en la placa: recuperarla ya en lugar de esperar al heartbeat.
    if (control !== 'none') void this.renewControl().catch(() => undefined);
  }

  private handleLostTransport(transport: DeviceTransport, generation: number): void {
    if (!this.isCurrent(transport, generation)) return;
    this.stopHeartbeat();
    this.generation += 1;
    this.setState({ phase: 'idle' });
    this.pendingCleanup = transport.disconnect().catch(() => undefined);
    this.emit({ type: 'disconnected', transport });
  }

  private isCurrent(transport: DeviceTransport, generation: number): boolean {
    return generation === this.generation && this.current.phase !== 'idle' && this.current.transport === transport;
  }

  private updateOpen(patch: { control?: ControlState; bootId?: string }): void {
    if (this.current.phase !== 'open') return;
    this.setState({ ...this.current, ...patch });
  }

  private setState(state: SessionState): void {
    this.current = state;
    this.emit({ type: 'state', state });
  }

  private emit(event: SessionEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
}
