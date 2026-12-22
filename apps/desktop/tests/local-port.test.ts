import { expect, it } from "vitest";
import { localPortCandidates, localPortRangeLabel, pickLocalPort } from "../src/local-port.js";

const busy = ({ taken }: { taken: number[] }) => ({ isFree: async ({ port }: { port: number }) => !taken.includes(port) });

it("uses 43120 when it is free", async () => {
 expect(await pickLocalPort({ ports: localPortCandidates() }, busy({ taken: [] }))).toBe(43120);
});

it("falls back to the next free slot in order", async () => {
 expect(await pickLocalPort({ ports: localPortCandidates() }, busy({ taken: [43120, 43121] }))).toBe(43122);
});

it("returns undefined when all ten slots are taken", async () => {
 expect(await pickLocalPort({ ports: localPortCandidates() }, busy({ taken: localPortCandidates() }))).toBeUndefined();
 expect(localPortRangeLabel()).toBe("43120-43129");
});
