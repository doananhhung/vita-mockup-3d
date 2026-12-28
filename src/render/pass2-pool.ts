/** Draws the frames of a video on several cores. Frames come back as promises; the caller keeps their order. */
import { Worker } from "node:worker_threads";
import type { DeviceScreens, ScreenPicture } from "../media/screen.js";
import type { ShotFrameSetup } from "./compose-frame.js";
import type { Pass2WorkerInit, Pass2WorkerReply, Pass2WorkerRequest } from "./pass2-worker.js";

export interface ComposedFrame {
  card?: boolean | undefined;
  frameRgb: Uint8Array;
  readMs: number;
}

interface Pending {
  worker: number;
  resolve(frame: ComposedFrame): void;
  reject(err: Error): void;
}

export class Pass2Pool {
  private readonly workers: Worker[];
  private readonly pending = new Map<number, Pending>();
  /** Why a worker is gone. Frames for it fail at once instead of waiting for an answer. */
  private readonly gone: Array<Error | undefined> = [];
  private nextId = 0;

  constructor(cacheDir: string, readonly size: number) {
    const init: Pass2WorkerInit = { cacheDir };
    this.workers = Array.from({ length: size }, (_, index) => {
      const worker = new Worker(new URL("./pass2-worker.js", import.meta.url), { workerData: init });
      worker.on("message", (reply: Pass2WorkerReply) => {
        const job = this.pending.get(reply.id);
        this.pending.delete(reply.id);
        if ("error" in reply) job?.reject(new Error(`Pass 2 worker failed: ${reply.error}`));
        else job?.resolve(reply);
      });
      worker.on("error", (err) => this.fail(index, err));
      worker.on("exit", (code) => this.fail(index, new Error(`Pass 2 worker exited unexpectedly with code ${code}`)));
      return worker;
    });
  }

  /** The setup for the frames that follow. */
  startShot(setup: ShotFrameSetup): void {
    for (const worker of this.workers) worker.postMessage({ type: "shot", setup } satisfies Pass2WorkerRequest);
  }

  draw(localFrame: number, screens: readonly DeviceScreens[], picture?: Uint8Array): Promise<ComposedFrame> {
    const id = this.nextId++;
    const worker = id % this.size;
    const transfer: ArrayBuffer[] = [];
    const own = (picture: ScreenPicture): ScreenPicture => {
      // A copy: the decoder shows the same picture again when the recording holds a frame.
      const bytes = new Uint8Array(picture.buffer);
      transfer.push(bytes.buffer);
      return { ...picture, buffer: bytes };
    };
    const sent = screens.map(({ main, cover }) => ({ ...(main ? { main: own(main) } : {}), ...(cover ? { cover: own(cover) } : {}) }));
    // A copy, like the screens: a background that has ended keeps its last picture.
    const background = picture && new Uint8Array(picture);
    if (background) transfer.push(background.buffer);
    const gone = this.gone[worker];
    if (gone) return Promise.reject(gone);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { worker, resolve, reject });
      this.workers[worker]!.postMessage({ type: "frame", id, localFrame, screens: sent, ...(background ? { picture: background } : {}) } satisfies Pass2WorkerRequest, transfer);
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.terminate()));
  }

  private fail(worker: number, err: Error): void {
    this.gone[worker] ??= err;
    for (const [id, job] of this.pending) {
      if (job.worker !== worker) continue;
      this.pending.delete(id);
      job.reject(err);
    }
  }
}
