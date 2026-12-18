import type {
  SpeedTestEvent,
  SpeedTestEventHandler,
  Unsubscribe,
} from "../results/resultTypes";

type Listener = (event: SpeedTestEvent) => void;

/** Report an exception the way the platform reports uncaught errors, without unwinding the caller. */
function reportUncaught(error: unknown): void {
  if (typeof reportError === "function") {
    reportError(error);
    return;
  }
  queueMicrotask(() => {
    throw error;
  });
}

/**
 * DOM `EventTarget`-style event bus: listeners added during dispatch wait for
 * the next event, removed (or removed and re-added) listeners are skipped, and
 * throwing listeners are reported without unwinding the caller.
 */
export class EngineEventBus {
  private readonly handlers = new Map<SpeedTestEvent["type"], Map<Listener, object>>();
  private readonly anyHandlers = new Map<Listener, object>();

  on<TEvent extends SpeedTestEvent["type"]>(
    event: TEvent,
    handler: SpeedTestEventHandler<TEvent>,
  ): Unsubscribe {
    const listener = handler as Listener;
    let registrations = this.handlers.get(event);
    if (!registrations) {
      registrations = new Map<Listener, object>();
      this.handlers.set(event, registrations);
    }
    if (!registrations.has(listener)) {
      registrations.set(listener, {});
    }
    return () => registrations.delete(listener);
  }

  onAny(handler: Listener): Unsubscribe {
    if (!this.anyHandlers.has(handler)) {
      this.anyHandlers.set(handler, {});
    }
    return () => this.anyHandlers.delete(handler);
  }

  emit(event: SpeedTestEvent): void {
    dispatch(this.handlers.get(event.type), event);
    dispatch(this.anyHandlers, event);
  }
}

function dispatch(
  registrations: Map<Listener, object> | undefined,
  event: SpeedTestEvent,
): void {
  if (!registrations || registrations.size === 0) {
    return;
  }
  if (registrations.size === 1) {
    const entry = registrations.entries().next().value;
    if (entry) {
      try {
        entry[0](event);
      } catch (error) {
        reportUncaught(error);
      }
    }
    return;
  }
  for (const [listener, token] of [...registrations]) {
    if (registrations.get(listener) !== token) {
      continue;
    }
    try {
      listener(event);
    } catch (error) {
      reportUncaught(error);
    }
  }
}
