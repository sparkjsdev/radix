import type { Progress } from "../core/progress.js";
import type { WorkerHandlers } from "./coreWorker.js";
/** The name of a handler that the pool's workers run. */
export type WorkerCall = keyof WorkerHandlers;
/** The argument of handler N. */
export type WorkerArgs<N extends WorkerCall> = Parameters<WorkerHandlers[N]>[0];
/** The result of handler N. */
export type WorkerResult<N extends WorkerCall> = Awaited<ReturnType<WorkerHandlers[N]>>;
/** Options of a call on a worker. */
export interface CallOptions {
    /**
     * Called with the handler's progress at most every 50 ms, and when the stage
     * changes or the handler finishes.
     */
    onProgress?: Progress;
    /** Aborting rejects the call at once and stops the handler at its next progress report. */
    signal?: AbortSignal;
}
declare class PooledWorker {
    readonly worker: Worker;
    dead?: Error;
    private pending;
    constructor(onDeath: (worker: PooledWorker) => void);
    call<N extends WorkerCall>(name: N, args: WorkerArgs<N>, { onProgress, signal }?: CallOptions): Promise<WorkerResult<N>>;
    terminate(reason?: Error): void;
}
/** One worker of a pool, held until release. */
export declare class WorkerLease {
    private worker?;
    private pool;
    /** Leases a worker, made by WorkerPool.acquire. */
    constructor(worker: PooledWorker, pool: WorkerPool);
    /**
     * Runs a handler on the leased worker. It throws after release.
     *
     * @param args The handler's argument. Its arrays are transferred.
     */
    call<N extends WorkerCall>(name: N, args: WorkerArgs<N>, options?: CallOptions): Promise<WorkerResult<N>>;
    release(): void;
}
/**
 * A pool of up to size workers, each made when a call first needs it. Arrays in
 * arguments are transferred, so the caller's are detached until the result
 * returns them.
 */
export declare class WorkerPool {
    /**
     * The most workers the pool makes.
     *
     * @default 4
     */
    readonly size: number;
    private static shared?;
    private workers;
    private idle;
    private waiting;
    private disposed;
    /**
     * Makes a pool without workers.
     *
     * @param [options.size=4] The most workers.
     */
    constructor({ size }?: {
        size?: number;
    });
    /** The shared pool, made on first use. */
    static get default(): WorkerPool;
    /**
     * A blob URL of the core module the workers run, made on first use, for an
     * app's own module workers to import.
     */
    static get coreUrl(): string;
    /** Whether this context can make workers, which a page can and Node and workers cannot. */
    static get available(): boolean;
    /** The workers made so far that are alive. */
    get workerCount(): number;
    /**
     * Runs a handler on the next free worker, in the order of the calls.
     *
     * @param args The handler's argument. Its arrays are transferred.
     */
    call<N extends WorkerCall>(name: N, args: WorkerArgs<N>, options?: CallOptions): Promise<WorkerResult<N>>;
    /**
     * Leases a worker once one is free. A disposed pool rejects.
     *
     * @param [options.signal] Stops the wait.
     */
    acquire({ signal, }?: {
        signal?: AbortSignal;
    }): Promise<WorkerLease>;
    /** Takes a worker back, called by WorkerLease.release. */
    give(worker: PooledWorker): void;
    /** Terminates the workers, and rejects their pending calls and the calls waiting for one. */
    dispose(): void;
    private wait;
    private spawn;
    private remove;
}
export {};
