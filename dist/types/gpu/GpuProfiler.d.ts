import { InspectorBase, type ComputeNode } from "three/webgpu";
/** The times GpuProfiler.collect averages per frame. */
export interface GpuProfile {
    /** Milliseconds per frame of each phase. */
    gpu: Record<string, number>;
    /** Milliseconds per frame of each phase. */
    cpu: Record<string, number>;
    /** The resolved frames the GPU times average over. */
    frames: number;
}
/** Times named phases on the GPU and the CPU. */
export declare class GpuProfiler extends InspectorBase {
    /**
     * The phase of the passes recorded from now on.
     *
     * @default "other"
     */
    label: string;
    private frame;
    private passes;
    private cpu;
    private cpuFrames;
    /**
     * Starts a frame. Call it before each frame's render.
     */
    beginFrame(): void;
    /** Runs fn with its passes labeled name, and times it on the CPU. */
    phase<T>(name: string, fn: () => T): T;
    /** Adds CPU milliseconds to a phase. */
    mark(name: string, ms: number): void;
    /** Called by three as a compute dispatch starts. */
    beginCompute(uid: string, computeNode: ComputeNode): void;
    /** Called by three as a render starts. */
    beginRender(uid: string): void;
    /**
     * Whether timestamps are tracked. Set it between frames, never inside a
     * render.
     */
    get active(): boolean;
    set active(on: boolean);
    /** Whether the device has timestamp queries. */
    get supported(): boolean;
    private backend;
    /**
     * Resolves pending queries.
     *
     * @return The times, or undefined when nothing new resolved.
     */
    collect(): Promise<GpuProfile | undefined>;
    /** Formats times as one line, with phases sorted by time. */
    static format(profile: GpuProfile): string;
}
