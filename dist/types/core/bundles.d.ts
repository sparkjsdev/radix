import { type ArrayFormat } from "./formats.js";
/** Channel formats, by channel name. */
export type BundleChannels = Record<string, ArrayFormat>;
/** A named set of channels that belong together. */
export interface BundleDef<C extends BundleChannels = BundleChannels> {
    channels: C;
    /** Elements per GPU texel, which leaves the CPU arrays unchanged. */
    packing: 1 | 2 | 4;
    /** Whether RDX files save the bundle, false for data rebuilt after loading. */
    serialize: boolean;
}
/** Bundle definitions, by bundle name. */
export type Schema = Record<string, BundleDef>;
/**
 * Defines a bundle of channels.
 *
 * @param [options.packing=1] Elements per GPU texel.
 * @param [options.serialize=true] Whether RDX files save the bundle.
 */
export declare function defineBundle<const C extends BundleChannels>(channels: C, { packing, serialize, }?: {
    packing?: 1 | 2 | 4;
    serialize?: boolean;
}): BundleDef<C>;
