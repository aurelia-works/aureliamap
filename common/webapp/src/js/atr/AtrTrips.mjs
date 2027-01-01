/*
 * AureliaMap: pure A-to-B trip planner over AtrLayer.network.
 * Supports multi-change routing, loops, one-way routes, closed stations,
 * duplicate station names (always keyed by station id), grounded time estimates,
 * and nearest-reachable fallback when no trip exists.
 */
import {arrivalRows} from "./AtrArrivals.mjs";
import {pickName, routeKey} from "./AtrNames.mjs";
import {foldText} from "./AtrSearch.mjs";

const DEFAULT_SPEED_BPS = 16; // ~57.6 km/h urban rail average in blocks/sec (1 block = 1 m)
const DWELL_SECONDS = 15;     // average dwell per stop
const TRANSFER_SECONDS = 150; // ~2.5 min walk + wait penalty when changing lines
const ABSTRACT_HOP_COST = 60;
const ABSTRACT_TRANSFER_COST = 240;

class MinHeap {
    constructor() {
        this.items = [];
    }
    get size() {
        return this.items.length;
    }
    push(node) {
        const items = this.items;
        items.push(node);
        let i = items.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (items[p].cost <= items[i].cost) break;
            const tmp = items[p];
            items[p] = items[i];
            items[i] = tmp;
            i = p;
        }
    }
    pop() {
        const items = this.items;
        if (items.length === 0) return null;
        const top = items[0];
        const last = items.pop();
        if (items.length > 0) {
            items[0] = last;
            let i = 0;
            const n = items.length;
            while (true) {
                let smallest = i;
                const l = (i << 1) + 1;
                const r = l + 1;
                if (l < n && items[l].cost < items[smallest].cost) smallest = l;
                if (r < n && items[r].cost < items[smallest].cost) smallest = r;
                if (smallest === i) break;
                const tmp = items[i];
                items[i] = items[smallest];
                items[smallest] = tmp;
                i = smallest;
            }
        }
        return top;
    }
}

function isFiniteCoord(v) {
    return typeof v === "number" && Number.isFinite(v);
}

function stationCoords(station, platform) {
    if (platform && isFiniteCoord(platform.x) && isFiniteCoord(platform.z)) {
        return {x: platform.x, y: isFiniteCoord(platform.y) ? platform.y : 64, z: platform.z};
    }
    if (station && isFiniteCoord(station.x) && isFiniteCoord(station.z)) {
        return {
            x: station.x,
            y: isFiniteCoord(platform && platform.y) ? platform.y : (isFiniteCoord(station.y) ? station.y : 64),
            z: station.z,
        };
    }
    return null;
}

function dist2D(a, b) {
    return Math.hypot(a.x - b.x, a.z - b.z);
}

function dist3D(p1, p2) {
    const dx = p1[0] - p2[0];
    const dy = (p1[1] || 0) - (p2[1] || 0);
    const dz = p1[2] - p2[2];
    return Math.hypot(dx, dy, dz);
}

function nearestShapeIndex(shape, coord, startIdx = 0) {
    let bestIdx = startIdx;
    let bestDistSq = Infinity;
    for (let i = startIdx; i < shape.length; i++) {
        const pt = shape[i];
        const dx = pt[0] - coord.x;
        const dz = pt[2] - coord.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
        }
    }
    return bestIdx;
}

/**
 * Computes cumulative lengths along route.shape and maps each platform index to a shape index.
 */
function buildRouteShapeIndex(route, stationById) {
    const shape = route.shape;
    if (!Array.isArray(shape) || shape.length < 2) return null;
    const cumLen = new Float64Array(shape.length);
    for (let i = 1; i < shape.length; i++) {
        cumLen[i] = cumLen[i - 1] + dist3D(shape[i - 1], shape[i]);
    }
    const calls = route.calls;
    const platforms = route.platforms || [];
    // the server says where in the shape each platform is
    if (Array.isArray(calls) && calls.length >= platforms.length && calls.every((call, i) => Number.isInteger(call) && call < shape.length && call >= (calls[i - 1] || 0))) {
        return {shape, cumLen, platIndices: calls.slice(0, platforms.length)};
    }
    const platIndices = [];
    let cursor = 0;
    for (const p of platforms) {
        const c = stationCoords(stationById.get(p.stationId), p);
        if (!c) return null;
        const idx = nearestShapeIndex(shape, c, cursor);
        platIndices.push(idx);
        cursor = idx;
    }
    return {shape, cumLen, platIndices};
}

function isRing(route) {
    const platforms = route.platforms || [];
    return !!(route.circular || route.loop) || (platforms.length > 1 && platforms[0].stationId === platforms[platforms.length - 1].stationId);
}

/**
 * Slices a route's shape polyline between two stations on a leg.
 * Handles both linear routes and loop wrap-around legs.
 *
 * @param {object} route
 * @param {string} fromStationId
 * @param {string} toStationId
 * @param {Map<string, object>} stationById
 * @returns {number[][]}
 */
export function sliceLegShape(route, fromStationId, toStationId, stationById) {
    const shape = route && route.shape;
    const platforms = (route && route.platforms) || [];
    if (!Array.isArray(shape) || shape.length < 2) {
        const a = stationCoords(stationById.get(fromStationId), platforms.find(p => p.stationId === fromStationId));
        const b = stationCoords(stationById.get(toStationId), platforms.find(p => p.stationId === toStationId));
        return a && b ? [[a.x, a.y, a.z], [b.x, b.y, b.z]] : [];
    }

    const fromIdx = platforms.findIndex(p => p.stationId === fromStationId);
    if (fromIdx < 0) return shape;

    // Look for toStationId after fromIdx first; if loop, wrap around
    let toIdx = -1;
    for (let i = fromIdx + 1; i < platforms.length; i++) {
        if (platforms[i].stationId === toStationId) {
            toIdx = i;
            break;
        }
    }
    const wrapped = toIdx < 0 && isRing(route);
    if (wrapped) {
        toIdx = platforms.findIndex(p => p.stationId === toStationId);
    }
    if (toIdx < 0) return shape;

    const indexed = buildRouteShapeIndex(route, stationById);
    if (!indexed) return shape;

    const sStart = indexed.platIndices[fromIdx];
    const sEnd = indexed.platIndices[toIdx];
    if (!wrapped && sEnd >= sStart) {
        const slice = shape.slice(sStart, sEnd + 1);
        return slice.length >= 2 ? slice : shape;
    }
    if (wrapped) {
        const tail = shape.slice(sStart);
        const head = shape.slice(0, sEnd + 1);
        const combined = tail.concat(head);
        return combined.length >= 2 ? combined : shape;
    }
    return shape;
}

/** Where a train on this route can still be going once it has served the trip; nothing when it does not serve it. */
function servedBeyond(route, fromId, toId) {
    const ids = (route.platforms || []).map(p => p.stationId);
    const from = ids.indexOf(fromId);
    if (from < 0 || !ids.includes(toId)) return [];
    if (isRing(route)) return ids;
    const to = ids.indexOf(toId, from + 1);
    return to < 0 ? [] : ids.slice(to);
}

/**
 * What tells a train that serves this leg from the line's other trains at the same platform: the ones going back,
 * those for another branch, and those that turn round before the stop. Arrivals name only the line and the end station.
 */
function boardingOf(leg, route, routes, stationById, nameMode) {
    const line = routeKey(route);
    const sameLine = routes.filter(other => routeKey(other) === line);
    const names = ids => ids.map(id => foldText(pickName((stationById.get(id) || {}).name, nameMode))).filter(Boolean);
    const beyond = new Map(sameLine.map(other => [other, servedBeyond(other, leg.fromId, leg.toId)]));
    const reached = new Set(names([...beyond.values()].flat()));
    const serving = new Set(sameLine.filter(other => beyond.get(other).length > 0).map(other => String(other.name || "")));
    return {
        platform: String(((route.platforms || [])[leg.platformIndex] || {}).name || ""),
        route: String(route.name || ""),
        otherRoutes: sameLine.map(other => String(other.name || "")).filter(name => !serving.has(name)),
        wrongWay: names(sameLine.flatMap(other => (other.platforms || []).map(p => p.stationId))).filter(name => !reached.has(name)),
    };
}

function isStationClosed(station, closedSet) {
    if (!station) return true;
    if (station.closed === true || station.open === false) return true;
    if (closedSet && closedSet.has(station.id)) return true;
    return false;
}

/**
 * Plans the best trip from fromId to toId over an ATR network.
 *
 * @param {{stations?: object[], routes?: object[]}|null} network
 * @param {string} fromId
 * @param {string} toId
 * @param {{closedStationIds?: Iterable<string>, transferPenaltySeconds?: number, nameMode?: string}} [options]
 * @returns {object}
 */
export function planTrip(network, fromId, toId, options = {}) {
    const nameMode = options.nameMode || "latin";
    const transferPenalty = typeof options.transferPenaltySeconds === "number" ? options.transferPenaltySeconds : TRANSFER_SECONDS;
    const closedSet = options.closedStationIds ? new Set(options.closedStationIds) : null;

    const stations = (network && network.stations) || [];
    const routes = (network && network.routes) || [];
    const stationById = new Map(stations.map(s => [s.id, s]));
    const routeById = new Map(routes.map(r => [r.id, r]));

    const fromStation = stationById.get(fromId);
    const toStation = stationById.get(toId);
    const fromName = fromStation ? pickName(fromStation.name, nameMode) : "";
    const toName = toStation ? pickName(toStation.name, nameMode) : "";

    if (!fromStation || !toStation) {
        return {
            found: false,
            reason: "unknown-station",
            fromId,
            fromName,
            toId,
            toName,
            nearestReachable: null,
        };
    }

    if (isStationClosed(fromStation, closedSet)) {
        return {
            found: false,
            reason: "from-closed",
            fromId,
            fromName,
            toId,
            toName,
            nearestReachable: null,
        };
    }

    if (fromId === toId) {
        return {
            found: true,
            sameStation: true,
            fromId,
            fromName,
            toId,
            toName,
            legs: [],
            changes: 0,
            totalStops: 0,
            estimateSeconds: 0,
            aboutMinutes: 0,
            aboutText: null,
            stationIds: [fromId],
            routeIds: [],
        };
    }

    // Build directed adjacency list: stationId -> Array<Edge>
    const adj = new Map();
    const addEdge = (u, edge) => {
        let list = adj.get(u);
        if (!list) {
            list = [];
            adj.set(u, list);
        }
        list.push(edge);
    };

    for (const route of routes) {
        if (route.hidden || route.suspended) continue;
        const platforms = route.platforms || [];
        if (platforms.length < 2) continue;

        const speed = isFiniteCoord(route.speed) && route.speed > 0 ? route.speed : DEFAULT_SPEED_BPS;
        const shapeIdx = buildRouteShapeIndex(route, stationById);
        const durations = Array.isArray(route.durations) ? route.durations : null;

        const addSegment = (iFrom, iTo) => {
            const pFrom = platforms[iFrom];
            const pTo = platforms[iTo];
            if (!pFrom || !pTo || pFrom.stationId === pTo.stationId) return;
            const sFrom = stationById.get(pFrom.stationId);
            const sTo = stationById.get(pTo.stationId);
            if (isStationClosed(sFrom, closedSet) || isStationClosed(sTo, closedSet)) return;

            let seconds = null;
            const measured = !!durations && isFiniteCoord(durations[iFrom]) && durations[iFrom] > 0;
            if (durations && isFiniteCoord(durations[iFrom]) && durations[iFrom] > 0) {
                seconds = durations[iFrom];
            } else {
                let distance = null;
                if (shapeIdx && iTo > iFrom) {
                    const len = shapeIdx.cumLen[shapeIdx.platIndices[iTo]] - shapeIdx.cumLen[shapeIdx.platIndices[iFrom]];
                    if (len > 0) distance = len;
                }
                if (distance === null) {
                    const cFrom = stationCoords(sFrom, pFrom);
                    const cTo = stationCoords(sTo, pTo);
                    if (cFrom && cTo) {
                        distance = dist2D(cFrom, cTo);
                    }
                }
                if (distance !== null && distance > 0) {
                    const dwell = isFiniteCoord(pTo.dwell) && pTo.dwell >= 0 ? pTo.dwell : DWELL_SECONDS;
                    seconds = distance / speed + dwell;
                }
            }

            addEdge(pFrom.stationId, {
                toId: pTo.stationId,
                routeId: route.id,
                platformIndex: iFrom,
                seconds,
                measured,
            });
        };

        for (let i = 0; i < platforms.length - 1; i++) {
            addSegment(i, i + 1);
        }
        // Loop wrap-around when route is flagged circular/loop without duplicating the start platform at the end
        if ((route.circular || route.loop) && platforms[0].stationId !== platforms[platforms.length - 1].stationId) {
            addSegment(platforms.length - 1, 0);
        }
    }

    const toClosed = isStationClosed(toStation, closedSet);

    // Dijkstra over state = (stationId, routeId | null)
    const bestCost = new Map();
    const prevState = new Map();
    const heap = new MinHeap();
    const startKey = `${fromId}\0`;
    bestCost.set(startKey, 0);
    heap.push({
        key: startKey,
        stationId: fromId,
        routeId: null,
        cost: 0,
        seconds: 0,
        hasTime: true,
        transfers: 0,
        hops: 0,
    });

    const reachableIds = new Set([fromId]);
    let goalState = null;

    while (heap.size > 0) {
        const cur = heap.pop();
        if (cur.cost > bestCost.get(cur.key)) continue;

        reachableIds.add(cur.stationId);

        if (!toClosed && cur.stationId === toId) {
            goalState = cur;
            break;
        }

        const edges = adj.get(cur.stationId);
        if (!edges) continue;

        for (const edge of edges) {
            const isTransfer = cur.routeId !== null && cur.routeId !== edge.routeId;
            const segHasTime = edge.seconds !== null;
            const nextHasTime = cur.hasTime && segHasTime;

            let stepCost;
            if (segHasTime) {
                stepCost = edge.seconds + (isTransfer ? transferPenalty : 0);
            } else {
                stepCost = ABSTRACT_HOP_COST + (isTransfer ? ABSTRACT_TRANSFER_COST : 0);
            }
            const nextCost = cur.cost + stepCost;
            const nextKey = `${edge.toId}\0${edge.routeId}`;
            const existing = bestCost.get(nextKey);
            if (existing !== undefined && existing <= nextCost) continue;

            bestCost.set(nextKey, nextCost);
            prevState.set(nextKey, {
                prevKey: cur.key,
                fromId: cur.stationId,
                toId: edge.toId,
                routeId: edge.routeId,
                platformIndex: edge.platformIndex,
                seconds: edge.seconds,
                measured: edge.measured,
                isTransfer,
            });
            heap.push({
                key: nextKey,
                stationId: edge.toId,
                routeId: edge.routeId,
                cost: nextCost,
                seconds: nextHasTime ? cur.seconds + edge.seconds + (isTransfer ? transferPenalty : 0) : 0,
                hasTime: nextHasTime,
                transfers: cur.transfers + (isTransfer ? 1 : 0),
                hops: cur.hops + 1,
            });
        }
    }

    if (!goalState) {
        // Find nearest reachable open stop to toStation
        const toCoord = stationCoords(toStation, null);
        let nearestReachable = null;
        if (toCoord) {
            let bestDist = Infinity;
            for (const rid of reachableIds) {
                if (rid === toId) continue;
                const st = stationById.get(rid);
                const c = stationCoords(st, null);
                if (!c) continue;
                const d = dist2D(c, toCoord);
                if (d < bestDist) {
                    bestDist = d;
                    nearestReachable = {
                        id: rid,
                        name: pickName(st.name, nameMode),
                        distance: Math.round(d),
                    };
                }
            }
        } else {
            // Fallback without coordinates: pick another reachable station if any
            for (const rid of reachableIds) {
                if (rid !== fromId && rid !== toId) {
                    const st = stationById.get(rid);
                    nearestReachable = {id: rid, name: pickName(st.name, nameMode), distance: null};
                    break;
                }
            }
        }

        return {
            found: false,
            reason: toClosed ? "to-closed" : "no-route",
            fromId,
            fromName,
            toId,
            toName,
            nearestReachable,
        };
    }

    // Reconstruct edges
    const steps = [];
    let cursorKey = goalState.key;
    while (cursorKey !== startKey) {
        const step = prevState.get(cursorKey);
        if (!step) break;
        steps.push(step);
        cursorKey = step.prevKey;
    }
    steps.reverse();

    // Group consecutive steps on the same routeId into legs
    const legs = [];
    for (const step of steps) {
        const lastLeg = legs[legs.length - 1];
        if (lastLeg && lastLeg.routeId === step.routeId) {
            lastLeg.stops.push(step.toId);
            lastLeg.toId = step.toId;
            if (lastLeg.estimateSeconds !== null && step.seconds !== null) {
                lastLeg.estimateSeconds += step.seconds;
            } else {
                lastLeg.estimateSeconds = null;
            }
        } else {
            const route = routeById.get(step.routeId);
            legs.push({
                routeId: step.routeId,
                routeKey: route ? routeKey(route) : step.routeId,
                routeName: route ? pickName(route.name, nameMode) : "",
                routeNumber: (route && route.number) || "",
                platformIndex: step.platformIndex,
                color: (route && route.color) || "888888",
                fromId: step.fromId,
                toId: step.toId,
                stops: [step.fromId, step.toId],
                estimateSeconds: step.seconds !== null ? step.seconds : null,
            });
        }
    }

    // Enrich legs with names, stop counts, and sliced route shapes
    const stationIds = new Set();
    const routeIds = new Set();
    let totalStops = 0;

    for (const leg of legs) {
        const route = routeById.get(leg.routeId);
        leg.fromName = pickName((stationById.get(leg.fromId) || {}).name, nameMode);
        leg.toName = pickName((stationById.get(leg.toId) || {}).name, nameMode);
        leg.stopNames = leg.stops.map(id => pickName((stationById.get(id) || {}).name, nameMode));
        leg.stopCount = leg.stops.length - 1;
        leg.boarding = route ? boardingOf(leg, route, routes, stationById, nameMode) : null;
        leg.shapeSlice = route ? sliceLegShape(route, leg.fromId, leg.toId, stationById) : [];
        if (leg.estimateSeconds !== null) {
            leg.estimateSeconds = Math.round(leg.estimateSeconds);
        }
        totalStops += leg.stopCount;
        routeIds.add(leg.routeId);
        leg.stops.forEach(id => stationIds.add(id));
    }

    const changes = Math.max(0, legs.length - 1);
    const estimateSeconds = goalState.hasTime ? Math.round(goalState.seconds) : null;
    // rail speeds differ many times over, so a time worked out from distance only ranks the routes and is never shown
    const aboutMinutes = estimateSeconds !== null && steps.every(step => step.measured) ? Math.max(1, Math.round(estimateSeconds / 60)) : null;

    return {
        found: true,
        sameStation: false,
        fromId,
        fromName,
        toId,
        toName,
        legs,
        changes,
        totalStops,
        estimateSeconds,
        aboutMinutes,
        aboutText: aboutMinutes !== null ? `about ${aboutMinutes} min` : null,
        stationIds: [...stationIds],
        routeIds: [...routeIds],
    };
}

/**
 * Resolves a station from URL parameters: prefers exact id match, then exact folded name match.
 * @param {object|null} network
 * @param {string|null} idParam
 * @param {string|null} nameParam
 * @param {string} [nameMode]
 * @returns {object|null}
 */
export function resolveStationParam(network, idParam, nameParam, nameMode = "latin") {
    const stations = (network && network.stations) || [];
    if (idParam) {
        const byId = stations.find(s => String(s.id) === String(idParam));
        if (byId) return byId;
    }
    if (!nameParam) return null;
    // Also allow passing a station id directly in ?from= / ?to=
    const directId = stations.find(s => String(s.id) === String(nameParam));
    if (directId) return directId;

    const target = foldText(nameParam);
    if (!target) return null;
    for (const s of stations) {
        if (foldText(pickName(s.name, nameMode)) === target) return s;
        const parts = String(s.name || "").split("||")[0].split("|");
        if (parts.some(p => foldText(p) === target)) return s;
    }
    return null;
}

/**
 * Matches the soonest upcoming departure at the origin station for the trip's first leg: this line, this direction, this platform.
 *
 * @param {object|null} response /mtr/api/map/arrivals response
 * @param {number} receivedAt
 * @param {number} now
 * @param {object|null} firstLeg
 * @param {string} [nameMode]
 * @returns {object|null}
 */
export function matchNextDeparture(response, receivedAt, now, firstLeg, nameMode = "latin") {
    if (!response || !response.data || !firstLeg) return null;
    const boarding = firstLeg.boarding || {platform: "", route: firstLeg.routeName || "", otherRoutes: [], wrongWay: []};
    const line = foldText(pickName(boarding.route, nameMode));
    const wrongWay = new Set(boarding.wrongWay);
    // the text after "||" tells the routes of a line apart, so a route that does not serve the trip is known by its full name
    const otherRoutes = new Set(boarding.otherRoutes);
    const arrivals = (response.data.arrivals || []).filter(arrival => {
        const name = String(arrival.routeName || "");
        return !arrival.isTerminating && foldText(pickName(name, nameMode)) === line && !otherRoutes.has(name)
            && (!boarding.platform || !arrival.platformName || String(arrival.platformName) === boarding.platform)
            && !wrongWay.has(foldText(pickName(arrival.destination, nameMode)));
    });
    return arrivalRows({...response, data: {...response.data, arrivals}}, receivedAt, now, nameMode)[0] || null;
}
