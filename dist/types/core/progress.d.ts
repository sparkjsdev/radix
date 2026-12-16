/** What a long job is doing. */
export type ProgressStage = "downloading" | "decoding" | "encoding" | "compressing";
/**
 * Reports how far a long job has come. It is called often, so code that
 * forwards it throttles.
 *
 * @param fraction The fraction done, from 0 to 1.
 */
export type Progress = (fraction: number, stage: ProgressStage) => void;
export declare function span(progress: Progress | undefined, from: number, to: number): Progress | undefined;
export declare function counter(progress: Progress | undefined, total: number, stage: ProgressStage): (i: number) => void | false;
export declare function readResponse(response: Response, progress?: Progress): Promise<Uint8Array<ArrayBuffer>>;
