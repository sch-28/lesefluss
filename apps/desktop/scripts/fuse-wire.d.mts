export type FuseState = "on" | "off" | "removed";
export declare const FUSES: readonly string[];
export declare const EXPECTED: Record<string, FuseState>;
export declare function readFuses(binary: Buffer): Record<string, FuseState> | null;
export declare function fuseMismatches(fuses: Record<string, FuseState> | null): string[];
