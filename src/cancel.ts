/**
 * Lets a caller stop a render. The signal follows the asynchronous work of that render, so every process and
 * worker it starts can be stopped without passing the signal through each function, and two renders in one
 * program do not stop each other.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";

const current = new AsyncLocalStorage<AbortSignal>();

/** Runs `work`; once the signal is aborted, it fails with the reason of the signal, whatever broke first. */
export async function withCancel<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  try {
    return await current.run(signal, work);
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}

export function throwIfCancelled(): void {
  current.getStore()?.throwIfAborted();
}

/** Calls `stop` when the render is cancelled. Returns a function that takes it back. */
export function onCancel(stop: () => void): () => void {
  const signal = current.getStore();
  if (!signal) return () => {};
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return () => signal.removeEventListener("abort", stop);
}

export function killOnCancel<P extends ChildProcess>(proc: P): P {
  const forget = onCancel(() => proc.kill("SIGKILL"));
  proc.once("close", forget).once("error", forget);
  return proc;
}
