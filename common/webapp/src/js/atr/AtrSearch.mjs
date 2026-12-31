/*
 * AureliaMap: forgiving search across ATR stations, lines and BlueMap places.
 * Pure functions so it can be tested directly under node --test.
 */
import {pickName, routeKey} from "./AtrNames.mjs";

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

/**
 * Strips accents/diacritics, lowercases, and normalizes punctuation to spaces.
 * @param {string} text
 * @returns {string}
 */
export function foldText(text) {
    return String(text || "")
        .normalize("NFD")
        .replace(COMBINING_MARKS, "")
        .toLowerCase()
        .replace(NON_WORD, " ")
        .trim();
}

/**
 * Bounded Damerau-Levenshtein distance (returns maxDist + 1 if distance exceeds maxDist).
 * @param {string} a
 * @param {string} b
 * @param {number} maxDist
 * @returns {number}
 */
export function editDistance(a, b, maxDist = 2) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (a === b) return 0;
    if (la === 0) return lb;
    if (lb === 0) return la;

    let prev2 = new Array(lb + 1);
    let prev1 = new Array(lb + 1);
    let curr = new Array(lb + 1);

    for (let j = 0; j <= lb; j++) prev1[j] = j;

    for (let i = 1; i <= la; i++) {
        curr[0] = i;
        let rowMin = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= lb; j++) {
            const cb = b.charCodeAt(j - 1);
            const cost = ca === cb ? 0 : 1;
            let best = Math.min(
                prev1[j] + 1,
                curr[j - 1] + 1,
                prev1[j - 1] + cost
            );
            if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
                best = Math.min(best, prev2[j - 2] + 1);
            }
            curr[j] = best;
            if (best < rowMin) rowMin = best;
        }
        if (rowMin > maxDist) return maxDist + 1;
        const tmp = prev2;
        prev2 = prev1;
        prev1 = curr;
        curr = tmp;
    }
    return prev1[lb];
}

/**
 * Scores how well a folded query matches a candidate string. Returns 0 for no match.
 * @param {string} queryFolded
 * @param {string} candidateRaw
 * @returns {number}
 */
export function scoreMatch(queryFolded, candidateRaw) {
    if (!queryFolded) return 0;
    const cand = foldText(candidateRaw);
    if (!cand) return 0;

    if (cand === queryFolded) return 100;
    if (cand.startsWith(queryFolded)) return 92 - Math.min(8, (cand.length - queryFolded.length) * 0.25);

    const candWords = cand.split(" ");
    const queryTokens = queryFolded.split(" ");

    if (queryTokens.length === 1) {
        for (const w of candWords) {
            if (w.startsWith(queryFolded)) return 84 - Math.min(6, (w.length - queryFolded.length) * 0.2);
        }
    }

    if (cand.includes(queryFolded)) return 76;

    // Multi-word or fuzzy token matching
    let totalScore = 0;
    let allMatched = true;
    for (const token of queryTokens) {
        let bestToken = 0;
        for (const w of candWords) {
            if (w === token) {
                bestToken = Math.max(bestToken, 86);
            } else if (w.startsWith(token)) {
                bestToken = Math.max(bestToken, 80);
            } else if (token.length >= 3 && w.includes(token)) {
                bestToken = Math.max(bestToken, 70);
            } else if (token.length >= 3) {
                const maxDist = token.length >= 6 ? 2 : 1;
                // Compare against whole word or same-length prefix for typo-while-typing
                const prefix = w.length > token.length + 1 ? w.slice(0, token.length + 1) : w;
                const dFull = editDistance(token, w, maxDist);
                const dPre = editDistance(token, prefix, maxDist);
                const d = Math.min(dFull, dPre);
                if (d <= maxDist) {
                    bestToken = Math.max(bestToken, 64 - d * 10);
                }
            }
        }
        if (bestToken === 0) {
            allMatched = false;
            break;
        }
        totalScore += bestToken;
    }
    if (allMatched && queryTokens.length > 0) {
        return totalScore / queryTokens.length;
    }

    // Whole-string fuzzy fallback for single-token typos across word boundaries (e.g. "centralstation")
    if (queryTokens.length === 1 && queryFolded.length >= 4) {
        const compactCand = cand.replace(/ /g, "");
        const maxDist = queryFolded.length >= 7 ? 2 : 1;
        const d = editDistance(queryFolded, compactCand.slice(0, Math.min(compactCand.length, queryFolded.length + maxDist)), maxDist);
        if (d <= maxDist) return 56 - d * 8;
    }

    return 0;
}

/**
 * Splits an MTR name into all searchable variants (before "||").
 * @param {string} rawName
 * @returns {string[]}
 */
export function nameVariants(rawName) {
    return String(rawName || "")
        .split("||")[0]
        .split("|")
        .map(part => part.trim())
        .filter(Boolean);
}

/**
 * Computes average platform height per station from routes.
 * @param {object} network
 * @returns {Map<string, number>}
 */
export function stationHeightsMap(network) {
    const sums = new Map();
    const counts = new Map();
    for (const route of (network && network.routes) || []) {
        for (const p of route.platforms || []) {
            if (typeof p.y === "number") {
                sums.set(p.stationId, (sums.get(p.stationId) || 0) + p.y);
                counts.set(p.stationId, (counts.get(p.stationId) || 0) + 1);
            }
        }
    }
    const result = new Map();
    for (const [id, sum] of sums) {
        result.set(id, sum / counts.get(id));
    }
    return result;
}

/**
 * Collects non-ATR, non-player, non-popup places from a BlueMap marker root.
 * @param {object} markerRoot
 * @param {Set<string>} [skipSets]
 * @returns {Array<{type: string, id: string, name: string, subtitle: string, x: number, y: number, z: number}>}
 */
export function collectPlaces(markerRoot, skipSets = new Set(["atr-lines", "atr-stations", "atr-trains", "bm-players", "bm-popup-set"])) {
    const places = [];
    if (!markerRoot) return places;

    function walk(set, parentLabel) {
        if (!set || skipSets.has(set.id)) return;
        const setLabel = set.label || parentLabel || "";
        const markersList = set.markers instanceof Map ? set.markers.values() : (set.markers || []);
        for (const marker of markersList) {
            const data = marker && marker.data ? marker.data : marker;
            const label = String((data && data.label) || "").trim();
            const pos = data && data.position;
            if (!label || !pos || typeof pos.x !== "number" || typeof pos.z !== "number") continue;
            places.push({
                type: "place",
                id: `${set.id}:${data.id}`,
                name: label,
                subtitle: setLabel,
                x: pos.x,
                y: typeof pos.y === "number" ? pos.y : 64,
                z: pos.z,
            });
        }
        const setsList = set.markerSets instanceof Map ? set.markerSets.values() : (set.markerSets || []);
        for (const child of setsList) {
            walk(child && child.data ? child.data : child, setLabel);
        }
    }

    walk(markerRoot, "");
    return places;
}

const TYPE_ORDER = {station: 0, line: 1, place: 2};

/**
 * Searches stations, lines and places, forgiving of spelling and accents.
 *
 * @param {string} query
 * @param {{stations?: object[], routes?: object[]}|null} network
 * @param {Array<{id: string, name: string, subtitle?: string, x: number, y?: number, z: number}>} [places]
 * @param {string} [nameMode]
 * @param {number} [limit]
 * @returns {Array<object>}
 */
export function searchNetwork(query, network, places = [], nameMode = "latin", limit = 10) {
    const q = foldText(query);
    if (!q) return [];

    const results = [];
    const routes = (network && network.routes) || [];
    const stations = (network && network.stations) || [];
    const routesById = new Map(routes.map(r => [r.id, r]));
    const heights = stationHeightsMap(network);

    // Count display names to disambiguate stations that share the same name
    const nameCounts = new Map();
    for (const s of stations) {
        const display = pickName(s.name, nameMode);
        const key = display.toLowerCase();
        nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }

    // 1. Stations
    for (const station of stations) {
        const variants = nameVariants(station.name);
        const stationRoutes = (station.routes || [])
            .map(id => routesById.get(id))
            .filter(r => r && !r.hidden);

        let best = 0;
        for (const v of variants) {
            best = Math.max(best, scoreMatch(q, v));
        }
        if (best === 0) continue;

        const name = pickName(station.name, nameMode);
        const otherNames = pickName(station.name, "all").split(" / ").filter(n => n && n !== name);
        const lineNames = [...new Set(stationRoutes.map(r => pickName(r.name, nameMode)).filter(Boolean))];
        const colors = [...new Set(stationRoutes.map(r => r.color).filter(Boolean))];
        const duplicate = (nameCounts.get(name.toLowerCase()) || 0) > 1;

        let subtitle = "";
        if (duplicate) {
            subtitle = lineNames.length ? lineNames.slice(0, 3).join(", ") : `${Math.round(station.x)}, ${Math.round(station.z)}`;
        } else if (otherNames.length) {
            subtitle = otherNames[0];
        } else if (lineNames.length) {
            subtitle = lineNames.slice(0, 2).join(" · ");
        }

        const y = heights.has(station.id) ? heights.get(station.id) : (typeof station.y === "number" ? station.y : 64);

        results.push({
            type: "station",
            id: station.id,
            name,
            subtitle,
            colors,
            x: station.x,
            y,
            z: station.z,
            closed: station.closed === true || station.open === false,
            score: best,
        });
    }

    // 2. Lines (grouped by routeKey so both directions appear as one line)
    const lineGroups = new Map();
    for (const route of routes) {
        if (route.hidden) continue;
        const key = routeKey(route);
        let group = lineGroups.get(key);
        if (!group) {
            group = {
                key,
                name: pickName(route.name, nameMode),
                rawName: route.name,
                number: route.number || "",
                color: route.color || "888888",
                suspended: !!route.suspended,
                routeIds: [],
                stationIds: new Set(),
                points: [],
            };
            lineGroups.set(key, group);
        }
        group.routeIds.push(route.id);
        if (!route.suspended) group.suspended = false;
        if (!group.number && route.number) group.number = route.number;
        for (const p of route.platforms || []) {
            group.stationIds.add(p.stationId);
        }
        for (const pt of route.shape || []) {
            group.points.push(pt);
        }
    }

    for (const group of lineGroups.values()) {
        const variants = nameVariants(group.rawName);
        if (group.number) variants.push(group.number);
        let best = 0;
        for (const v of variants) {
            best = Math.max(best, scoreMatch(q, v));
        }
        if (best === 0) continue;

        results.push({
            type: "line",
            id: group.key,
            name: group.name,
            number: group.number,
            subtitle: `${group.stationIds.size} stops${group.suspended ? " · Suspended" : ""}`,
            colors: [group.color],
            routeIds: group.routeIds,
            points: group.points,
            suspended: group.suspended,
            score: best,
        });
    }

    // 3. Places (BlueMap markers)
    for (const place of places || []) {
        const best = Math.max(
            scoreMatch(q, place.name),
            place.subtitle ? scoreMatch(q, place.subtitle) * 0.75 : 0
        );
        if (best === 0) continue;
        results.push({
            type: "place",
            id: place.id,
            name: place.name,
            subtitle: place.subtitle || "Place",
            colors: [],
            x: place.x,
            y: typeof place.y === "number" ? place.y : 64,
            z: place.z,
            score: best,
        });
    }

    results.sort((a, b) => {
        if (Math.abs(b.score - a.score) > 0.5) return b.score - a.score;
        const ta = TYPE_ORDER[a.type] ?? 9;
        const tb = TYPE_ORDER[b.type] ?? 9;
        if (ta !== tb) return ta - tb;
        return a.name.localeCompare(b.name);
    });

    return results.slice(0, limit);
}
