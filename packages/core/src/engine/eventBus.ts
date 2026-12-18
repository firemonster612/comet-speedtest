import type {
  SpeedTestEvent,
  SpeedTestEventHandler,
  SpeedTestState,
  SpeedTestSubscriber,
  Unsubscribe,
} from "../results/resultTypes";
import { cloneSpeedTestState } from "./runHelpers";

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
  private readonly anyHandlers = new Map<SpeedTestSubscriber, object>();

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

  onAny(handler: SpeedTestSubscriber): Unsubscribe {
    if (!this.anyHandlers.has(handler)) {
      this.anyHandlers.set(handler, {});
    }
    return () => this.anyHandlers.delete(handler);
  }

  hasAny(): boolean {
    return this.anyHandlers.size > 0;
  }

  emit(event: SpeedTestEvent, stateSnapshot?: SpeedTestState): void {
    const typedRegistrations = this.handlers.get(event.type);
    const typedEntries =
      typedRegistrations && typedRegistrations.size > 0
        ? [...typedRegistrations]
        : null;
    const anyEntries = this.anyHandlers.size > 0 ? [...this.anyHandlers] : null;

    if (typedEntries && typedRegistrations) {
      for (const [listener, token] of typedEntries) {
        if (typedRegistrations.get(listener) !== token) {
          continue;
        }
        try {
          listener(event);
        } catch (error) {
          reportUncaught(error);
        }
      }
    }

    if (anyEntries && stateSnapshot) {
      const multiple = anyEntries.length > 1;
      for (const [subscriber, token] of anyEntries) {
        if (this.anyHandlers.get(subscriber) !== token) {
          continue;
        }
        try {
          subscriber(
            multiple ? cloneSpeedTestState(stateSnapshot) : stateSnapshot,
            event,
          );
        } catch (error) {
          reportUncaught(error);
        }
      }
    }
  }
}
