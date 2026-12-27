// A box scan spread over ticks, so big searches do not freeze the game in ChatTriggers.
// step(k, budget) returns the list of hits when a sweep finishes, else null. It then starts over.

export function createScan(box, test, step) {
    if (step === undefined) step = 1; // no default parameters: the game drops them
    let b = null;
    let x = 0;
    let y = 0;
    let z = 0;
    let hits = [];
    return {
        step(k, budget) {
            if (budget === undefined) budget = 6000; // no default parameters: the game drops them
            if (!b) {
                b = box(k);
                x = b.x0;
                y = b.y0;
                z = b.z0;
                hits = [];
            }
            for (let n = 0; n < budget; n++) {
                const hit = test(k, x, y, z);
                if (hit) hits.push(hit === true ? { x, y, z } : hit);
                if ((z += step) <= b.z1) continue;
                z = b.z0;
                if ((x += step) <= b.x1) continue;
                x = b.x0;
                if ((y += step) <= b.y1) continue;
                b = null;
                return hits;
            }
            return null;
        },
    };
}

export const around = (r, down, up) => (k) => {
    const m = k.me();
    const x = Math.floor(m.x);
    const y = Math.floor(m.y);
    const z = Math.floor(m.z);
    return { x0: x - r, x1: x + r, y0: y - down, y1: y + up, z0: z - r, z1: z + r };
};
