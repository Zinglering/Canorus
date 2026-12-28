// Two-stage Heart of the Mountain (HOTM) optimizer:
// Stage 1: Connected token optimization (Steiner-path greedy expansion + BFS unlock order).
// Stage 2: Independent Mithril / Gemstone / Glacite marginal value-per-powder allocation.

import {
    ADJACENCY,
    ALL_PERKS,
    PERKS_BY_ID,
    findPerkByName,
    getNextLevelCost,
    getPerkActivityScore,
    getTotalPowderCost,
} from './HotmData';

const ROOT_ID = 'mining_speed';
const COTM_ID = 'core_of_the_mountain';

export function parsePerkList(raw) {
    const out = new Set();
    if (!raw) return out;
    const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;\n]+/);
    for (let i = 0; i < parts.length; i++) {
        const trimmed = String(parts[i] || '').trim();
        if (!trimmed) continue;
        const found = findPerkByName(trimmed);
        if (found) out.add(found.id);
    }
    return out;
}

function isNodeAllowed(id, maxTier, bannedSet, cotmUnlocked) {
    const p = PERKS_BY_ID[id];
    if (!p) return false;
    if (p.tier > maxTier) return false;
    if (bannedSet.has(id)) return false;
    if (id === COTM_ID && !cotmUnlocked) return false;
    return true;
}

function tokenCostOf(id) {
    const p = PERKS_BY_ID[id];
    return p ? Number(p.tokenCost || 0) : 1;
}

// Shortest valid path (by token cost, tie-break by hop count) from any node in `unlockedSet` to `targetId`.
// Returns array of new node IDs to add (excluding already unlocked nodes, including targetId), or null if unreachable.
function findShortestPathTo(unlockedSet, targetId, maxTier, bannedSet, cotmUnlocked) {
    if (unlockedSet.has(targetId)) return [];
    if (!isNodeAllowed(targetId, maxTier, bannedSet, cotmUnlocked)) return null;

    // 0-1 BFS (since Core of the Mountain costs 0 tokens and normal nodes cost 1 token)
    const dist = {};
    const parent = {};
    const queue = [];

    unlockedSet.forEach((id) => {
        dist[id] = 0;
        queue.push(id);
    });

    while (queue.length > 0) {
        const cur = queue.shift();
        if (cur === targetId) break;
        const neighbors = ADJACENCY[cur] || [];
        for (let i = 0; i < neighbors.length; i++) {
            const nxt = neighbors[i];
            if (!isNodeAllowed(nxt, maxTier, bannedSet, cotmUnlocked)) continue;
            const w = unlockedSet.has(nxt) ? 0 : tokenCostOf(nxt);
            const nd = dist[cur] + w;
            if (dist[nxt] === undefined || nd < dist[nxt]) {
                dist[nxt] = nd;
                parent[nxt] = cur;
                if (w === 0) queue.unshift(nxt);
                else queue.push(nxt);
            }
        }
    }

    if (dist[targetId] === undefined) return null;
    const path = [];
    let cur = targetId;
    while (cur && !unlockedSet.has(cur)) {
        path.push(cur);
        cur = parent[cur];
    }
    path.reverse();
    return path;
}

// Effective node value for Stage 1 token selection, accounting for available powder and active-ability cap.
function getNodeSelectionValue(id, ctx) {
    const p = PERKS_BY_ID[id];
    if (!p) return 0;
    if (id === COTM_ID) return 1; // Free bridge node

    let base = getPerkActivityScore(id, ctx.activity, ctx.priority);

    // Only one pickaxe ability can be active at a time.
    // Once we already have an ability chosen (or user selected None), extra abilities have minimal intrinsic value
    // (they can still be picked as bridges if their path leads to high-value perks).
    if (p.isAbility) {
        if (ctx.preferredAbility === 'None') return 1;
        if (ctx.preferredAbilityId) {
            return id === ctx.preferredAbilityId ? base * 1.5 + 40 : 2;
        }
        if (ctx.chosenAbilityId && ctx.chosenAbilityId !== id) {
            return 2;
        }
    }

    // In Current Powder mode, scale powder-using perks slightly by whether the player has powder for that pool
    // so we don't waste tokens on a tier-10 Glacite perk when the player has 0 Glacite powder unless it's high-value.
    if (ctx.mode === 'Current Powder' && p.powder !== 'none') {
        const pool = ctx.powder[p.powder] || 0;
        const lv2Cost = getNextLevelCost(p, 2);
        if (pool < lv2Cost) {
            // Level 1 still gives base stats, so keep 45% value rather than 0
            base *= 0.45;
        }
    }

    if (ctx.forcedSet.has(id)) base += 500;
    return base;
}

// Compute BFS unlock order starting from ROOT_ID so every click is guaranteed adjacent to an already-unlocked node.
export function computeUnlockOrder(unlockedSet) {
    const order = [];
    if (!unlockedSet.has(ROOT_ID)) return order;
    const visited = new Set([ROOT_ID]);
    const queue = [ROOT_ID];

    while (queue.length > 0) {
        const cur = queue.shift();
        order.push(cur);
        const neighbors = (ADJACENCY[cur] || []).slice().sort((a, b) => {
            const pa = PERKS_BY_ID[a];
            const pb = PERKS_BY_ID[b];
            return pa.tier - pb.tier || pa.col - pb.col;
        });
        for (let i = 0; i < neighbors.length; i++) {
            const nxt = neighbors[i];
            if (unlockedSet.has(nxt) && !visited.has(nxt)) {
                visited.add(nxt);
                queue.push(nxt);
            }
        }
    }
    return order;
}

// Stage 2: Allocate Mithril, Gemstone, and Glacite powder independently by marginal value per powder.
function allocatePowder(unlockedIds, ctx) {
    const levels = {};
    const spent = { mithril: 0, gemstone: 0, glacite: 0 };
    const remaining = {
        mithril: Math.max(0, Math.floor(ctx.powder.mithril || 0)),
        gemstone: Math.max(0, Math.floor(ctx.powder.gemstone || 0)),
        glacite: Math.max(0, Math.floor(ctx.powder.glacite || 0)),
    };

    for (let i = 0; i < unlockedIds.length; i++) {
        const id = unlockedIds[i];
        const p = PERKS_BY_ID[id];
        if (!p) continue;
        if (id === COTM_ID) {
            levels[id] = ctx.cotmLevel || 0;
        } else {
            levels[id] = 1; // Token unlock grants level 1
        }
    }

    if (ctx.mode === 'Maxed End-Goal') {
        for (let i = 0; i < unlockedIds.length; i++) {
            const id = unlockedIds[i];
            const p = PERKS_BY_ID[id];
            if (!p || p.powder === 'none' || id === COTM_ID) continue;
            levels[id] = p.max;
            spent[p.powder] += getTotalPowderCost(p, p.max);
        }
        return {
            levels,
            spent,
            remaining: {
                mithril: Math.max(0, remaining.mithril - spent.mithril),
                gemstone: Math.max(0, remaining.gemstone - spent.gemstone),
                glacite: Math.max(0, remaining.glacite - spent.glacite),
            },
        };
    }

    const pools = ['mithril', 'gemstone', 'glacite'];
    for (let pi = 0; pi < pools.length; pi++) {
        const pool = pools[pi];
        const candidates = unlockedIds.filter((id) => {
            const p = PERKS_BY_ID[id];
            return p && p.powder === pool && p.max > 1;
        });
        if (candidates.length === 0 || remaining[pool] <= 0) continue;

        // Precompute per-level utility for each candidate perk in this pool.
        // Dividing activity score by max level normalizes total perk power across 10-level and 200-level perks.
        const perLevelGain = {};
        for (let i = 0; i < candidates.length; i++) {
            const id = candidates[i];
            const p = PERKS_BY_ID[id];
            const score = getPerkActivityScore(id, ctx.activity, ctx.priority);
            perLevelGain[id] = score / Math.max(1, p.max);
        }

        // Greedy marginal value-per-powder loop: pick highest (gain / nextCost) that fits remaining powder.
        let guard = 0;
        while (guard++ < 5000) {
            let bestId = null;
            let bestRatio = -1;
            let bestCost = 0;

            for (let i = 0; i < candidates.length; i++) {
                const id = candidates[i];
                const p = PERKS_BY_ID[id];
                const cur = levels[id];
                if (cur >= p.max) continue;
                const cost = getNextLevelCost(p, cur + 1);
                if (cost <= 0 || cost > remaining[pool]) continue;
                const ratio = perLevelGain[id] / cost;
                if (ratio > bestRatio) {
                    bestRatio = ratio;
                    bestId = id;
                    bestCost = cost;
                }
            }

            if (!bestId) break;
            levels[bestId] += 1;
            remaining[pool] -= bestCost;
            spent[pool] += bestCost;
        }
    }

    return { levels, spent, remaining };
}

export function validatePlan(plan, options) {
    const errors = [];
    const maxTier = options.maxTier || 1;
    const tokenBudget = options.tokenBudget || 0;
    const bannedSet = options.bannedSet || new Set();

    if (!plan || !Array.isArray(plan.unlockOrder)) {
        return { valid: false, errors: ['Missing plan'] };
    }

    const seen = new Set();
    let tokens = 0;

    for (let i = 0; i < plan.unlockOrder.length; i++) {
        const id = plan.unlockOrder[i];
        const p = PERKS_BY_ID[id];
        if (!p) {
            errors.push('Unknown perk: ' + id);
            continue;
        }
        if (p.tier > maxTier) errors.push(p.name + ' exceeds HOTM tier ' + maxTier);
        if (bannedSet.has(id)) errors.push(p.name + ' is banned');
        if (id !== ROOT_ID) {
            const hasNeighbor = (ADJACENCY[id] || []).some((n) => seen.has(n));
            if (!hasNeighbor) errors.push(p.name + ' is not connected to an earlier unlocked perk');
        }
        seen.add(id);
        tokens += tokenCostOf(id);
    }

    if (tokens > tokenBudget) {
        errors.push('Token budget exceeded: ' + tokens + ' > ' + tokenBudget);
    }

    return { valid: errors.length === 0, errors };
}

export function optimizeHotmTree(options) {
    const opts = options || {};
    const maxTier = Math.max(1, Math.min(10, Math.floor(Number(opts.maxTier) || 1)));
    const tokenBudget = Math.max(1, Math.floor(Number(opts.tokenBudget) || 1));
    const cotmLevel = Math.max(0, Math.floor(Number(opts.cotmLevel) || 0));
    const cotmUnlocked = cotmLevel > 0;
    const activity = opts.activity || 'Crystal Hollows Gemstones';
    const priority = opts.priority || 'Balanced';
    const mode = opts.mode || 'Current Powder';
    const preferredAbility = opts.preferredAbility || 'Auto Best';
    const rawPowder = opts.powder || {};
    const powder = {
        mithril: Math.max(0, Number(rawPowder.mithril) || 0),
        gemstone: Math.max(0, Number(rawPowder.gemstone) || 0),
        glacite: Math.max(0, Number(rawPowder.glacite) || 0),
    };

    const bannedSet = opts.bannedSet instanceof Set ? new Set(opts.bannedSet) : parsePerkList(opts.bannedPerks);
    const forcedSet = opts.forcedSet instanceof Set ? new Set(opts.forcedSet) : parsePerkList(opts.forcedPerks);

    // Never allow banning the Tier 1 root perk
    bannedSet.delete(ROOT_ID);

    let preferredAbilityId = null;
    if (preferredAbility !== 'Auto Best' && preferredAbility !== 'None') {
        const found = findPerkByName(preferredAbility);
        if (found && found.isAbility && found.tier <= maxTier && !bannedSet.has(found.id)) {
            preferredAbilityId = found.id;
        }
    }

    const ctx = {
        maxTier,
        tokenBudget,
        cotmLevel,
        cotmUnlocked,
        activity,
        priority,
        mode,
        preferredAbility,
        preferredAbilityId,
        chosenAbilityId: preferredAbilityId,
        powder,
        bannedSet,
        forcedSet,
    };

    const unlocked = new Set([ROOT_ID]);
    let tokensUsed = tokenCostOf(ROOT_ID);
    const warnings = [];

    const addPath = (path) => {
        if (!path || path.length === 0) return true;
        let cost = 0;
        for (let i = 0; i < path.length; i++) {
            if (!unlocked.has(path[i])) cost += tokenCostOf(path[i]);
        }
        if (tokensUsed + cost > tokenBudget) return false;
        for (let i = 0; i < path.length; i++) {
            if (!unlocked.has(path[i])) {
                unlocked.add(path[i]);
                tokensUsed += tokenCostOf(path[i]);
                const p = PERKS_BY_ID[path[i]];
                if (p && p.isAbility && !ctx.chosenAbilityId && ctx.preferredAbility !== 'None') {
                    ctx.chosenAbilityId = p.id;
                }
            }
        }
        return true;
    };

    // 1. Connect preferred pickaxe ability first (if explicitly requested)
    if (preferredAbilityId) {
        const path = findShortestPathTo(unlocked, preferredAbilityId, maxTier, bannedSet, cotmUnlocked);
        if (!path || !addPath(path)) {
            warnings.push('Could not fit preferred ability: ' + PERKS_BY_ID[preferredAbilityId].name);
        }
    }

    // 2. Connect forced perks (ordered by tier ascending so lower bridges connect cleanly)
    const forcedList = Array.from(forcedSet)
        .filter((id) => isNodeAllowed(id, maxTier, bannedSet, cotmUnlocked))
        .sort((a, b) => PERKS_BY_ID[a].tier - PERKS_BY_ID[b].tier);

    for (let i = 0; i < forcedList.length; i++) {
        const id = forcedList[i];
        if (unlocked.has(id)) continue;
        const path = findShortestPathTo(unlocked, id, maxTier, bannedSet, cotmUnlocked);
        if (!path || !addPath(path)) {
            warnings.push('Could not fit forced perk: ' + PERKS_BY_ID[id].name);
        }
    }

    // 3. Steiner-path greedy expansion: pick the highest value-per-token reachable path until tokens run out.
    while (tokensUsed < tokenBudget) {
        const remainingTokens = tokenBudget - tokensUsed;
        let bestPath = null;
        let bestScorePerToken = -1;
        let bestTotalVal = -1;

        for (let i = 0; i < ALL_PERKS.length; i++) {
            const candidate = ALL_PERKS[i];
            if (unlocked.has(candidate.id)) continue;
            if (!isNodeAllowed(candidate.id, maxTier, bannedSet, cotmUnlocked)) continue;

            const path = findShortestPathTo(unlocked, candidate.id, maxTier, bannedSet, cotmUnlocked);
            if (!path || path.length === 0) continue;

            let pathCost = 0;
            let pathValue = 0;
            for (let j = 0; j < path.length; j++) {
                pathCost += tokenCostOf(path[j]);
                pathValue += getNodeSelectionValue(path[j], ctx);
            }
            if (pathCost > remainingTokens) continue;
            if (pathCost === 0) {
                // Free bridge (Core of the Mountain) — only pick if it actually adds value or unlocks a path
                continue;
            }

            const ratio = pathValue / pathCost;
            if (ratio > bestScorePerToken || (Math.abs(ratio - bestScorePerToken) < 1e-6 && pathValue > bestTotalVal)) {
                bestScorePerToken = ratio;
                bestTotalVal = pathValue;
                bestPath = path;
            }
        }

        if (!bestPath) break;
        if (!addPath(bestPath)) break;
    }

    // Choose the single best active pickaxe ability among unlocked abilities
    let activeAbility = null;
    if (preferredAbility !== 'None') {
        if (preferredAbilityId && unlocked.has(preferredAbilityId)) {
            activeAbility = preferredAbilityId;
        } else {
            let bestAbScore = -1;
            unlocked.forEach((id) => {
                const p = PERKS_BY_ID[id];
                if (!p || !p.isAbility) return;
                const sc = getPerkActivityScore(id, activity, priority);
                if (sc > bestAbScore) {
                    bestAbScore = sc;
                    activeAbility = id;
                }
            });
        }
    }

    const unlockOrder = computeUnlockOrder(unlocked);
    const powderResult = allocatePowder(unlockOrder, ctx);

    // Compute total weighted score of final build
    let totalScore = 0;
    for (let i = 0; i < unlockOrder.length; i++) {
        const id = unlockOrder[i];
        const p = PERKS_BY_ID[id];
        if (!p || id === COTM_ID) continue;
        if (p.isAbility && id !== activeAbility) continue;
        const base = getPerkActivityScore(id, activity, priority);
        const lvl = powderResult.levels[id] || 1;
        const frac = p.max <= 1 ? 1 : 0.25 + 0.75 * (lvl / p.max);
        totalScore += base * frac;
    }

    const plan = {
        activity,
        priority,
        mode,
        maxTier,
        tokenBudget,
        tokensUsed,
        tokensRemaining: tokenBudget - tokensUsed,
        cotmLevel,
        unlockOrder,
        levels: powderResult.levels,
        powderBudget: powder,
        powderSpent: powderResult.spent,
        powderRemaining: powderResult.remaining,
        activeAbility,
        totalScore: Math.round(totalScore * 10) / 10,
        warnings,
    };

    plan.validation = validatePlan(plan, { maxTier, tokenBudget, bannedSet });
    return plan;
}
