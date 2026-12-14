import type { Worker } from "worker_threads";
import type { InstalledSource } from "./types";

export type PluginJob = {
  source: InstalledSource;
  method: "getHome" | "browse" | "search" | "getDetails" | "getEpisodes" | "getStreams" | "presets";
  args: unknown[];
};

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

// A source stays on the same lane so its VM and cookie jar survive between calls.
// Never retry a dispatched job: the plugin may already have made a POST.
class Lane {
  private worker?: Worker;
  private sequence = 0;
  private pending = new Map<number, Pending>();

  private start() {
    const { Worker } = require("worker_threads") as typeof import("worker_threads");
    const worker = new Worker(__filename, { workerData: { mode: "atris-plugin" } });
    const stop = () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const job of this.pending.values()) {
        clearTimeout(job.timer);
        job.reject(new Error("PLUGIN_WORKER_STOPPED"));
      }
      this.pending.clear();
    };
    worker.on("error", stop);
    worker.on("exit", stop);
    worker.on("message", ({ id, value, error }) => {
      const job = this.pending.get(id);
      if (!job) return;
      clearTimeout(job.timer);
      this.pending.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(value);
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  run(job: PluginJob, fallback: () => unknown) {
    let worker: Worker;
    try {
      worker = this.worker || this.start();
    } catch {
      return Promise.resolve(fallback());
    }
    if (this.pending.size >= 24) return Promise.reject(new Error("PLUGIN_QUEUE_FULL"));
    return new Promise<unknown>((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("PLUGIN_TIMEOUT"));
        if (this.worker === worker) void worker.terminate();
      }, 55000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ id, job });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    return this.worker?.terminate();
  }
}

export class PluginPool {
  private lanes = [new Lane(), new Lane()];
  private owners = new Map<string, Lane>();

  run(job: PluginJob, fallback: () => unknown) {
    let lane = this.owners.get(job.source.id);
    if (!lane) {
      lane = this.lanes[this.owners.size % this.lanes.length];
      this.owners.set(job.source.id, lane);
    }
    return lane.run(job, fallback);
  }

  async close() {
    await Promise.all(this.lanes.map(lane => lane.close()));
  }
}
