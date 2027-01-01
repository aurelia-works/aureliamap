import {test} from "node:test";
import assert from "node:assert/strict";
import {matchNextDeparture, planTrip, resolveStationParam} from "../src/js/atr/AtrTrips.mjs";

function makeNetwork() {
    return {
        stations: [
            {id: "A", name: "Alpha", x: 0, z: 0, routes: ["r1-f", "r1-b"]},
            {id: "B", name: "Beta", x: 300, z: 0, routes: ["r1-f", "r1-b", "r2-f", "r2-b"]},
            {id: "C", name: "Gamma", x: 600, z: 0, routes: ["r1-f", "r1-b"]},
            {id: "D", name: "Delta", x: 300, z: 400, routes: ["r2-f", "r2-b", "r3-f", "r3-b"]},
            {id: "E", name: "Epsilon", x: 700, z: 400, routes: ["r3-f", "r3-b"]},
            {id: "F", name: "Zeta", x: 1000, z: 400, routes: ["r3-f", "r3-b"]},
            // Isolated island
            {id: "X", name: "Island West", x: 650, z: 800, routes: ["rx"]},
            {id: "Y", name: "Island East", x: 950, z: 800, routes: ["rx"]},
        ],
        routes: [
            {
                id: "r1-f", name: "Red Line||East", number: "R1", color: "e53935",
                platforms: [{stationId: "A", y: 64}, {stationId: "B", y: 64}, {stationId: "C", y: 64}],
                shape: [[0, 64, 0], [300, 64, 0], [600, 64, 0]],
            },
            {
                id: "r1-b", name: "Red Line||West", number: "R1", color: "e53935",
                platforms: [{stationId: "C", y: 64}, {stationId: "B", y: 64}, {stationId: "A", y: 64}],
                shape: [[600, 64, 0], [300, 64, 0], [0, 64, 0]],
            },
            {
                id: "r2-f", name: "Blue Line||South", number: "B2", color: "1e88e5",
                platforms: [{stationId: "B", y: 64}, {stationId: "D", y: 64}],
                shape: [[300, 64, 0], [300, 64, 400]],
            },
            {
                id: "r2-b", name: "Blue Line||North", number: "B2", color: "1e88e5",
                platforms: [{stationId: "D", y: 64}, {stationId: "B", y: 64}],
                shape: [[300, 64, 400], [300, 64, 0]],
            },
            {
                id: "r3-f", name: "Green Line||East", number: "G3", color: "43a047",
                platforms: [{stationId: "D", y: 64}, {stationId: "E", y: 64}, {stationId: "F", y: 64}],
                shape: [[300, 64, 400], [700, 64, 400], [1000, 64, 400]],
            },
            {
                id: "r3-b", name: "Green Line||West", number: "G3", color: "43a047",
                platforms: [{stationId: "F", y: 64}, {stationId: "E", y: 64}, {stationId: "D", y: 64}],
                shape: [[1000, 64, 400], [700, 64, 400], [300, 64, 400]],
            },
            {
                id: "rx", name: "Island Shuttle", number: "S9", color: "8e24aa",
                platforms: [{stationId: "X", y: 64}, {stationId: "Y", y: 64}],
                shape: [[650, 64, 800], [950, 64, 800]],
            },
        ],
    };
}

test("one line direct trip, without a time that was only worked out from the distance", () => {
    const trip = planTrip(makeNetwork(), "A", "C");
    assert.equal(trip.found, true);
    assert.equal(trip.changes, 0);
    assert.equal(trip.totalStops, 2);
    assert.equal(trip.legs.length, 1);
    assert.equal(trip.legs[0].routeName, "Red Line");
    assert.deepEqual(trip.legs[0].stops, ["A", "B", "C"]);
    assert.ok(trip.estimateSeconds > 0);
    assert.equal(trip.aboutText, null);
});

test("one change and two changes", () => {
    const net = makeNetwork();

    const oneChange = planTrip(net, "A", "D");
    assert.equal(oneChange.found, true);
    assert.equal(oneChange.changes, 1);
    assert.equal(oneChange.legs.length, 2);
    assert.equal(oneChange.legs[0].toId, "B");
    assert.equal(oneChange.legs[1].fromId, "B");
    assert.equal(oneChange.legs[1].toId, "D");

    const twoChanges = planTrip(net, "A", "F");
    assert.equal(twoChanges.found, true);
    assert.equal(twoChanges.changes, 2);
    assert.equal(twoChanges.legs.length, 3);
    assert.deepEqual(twoChanges.legs.map(l => l.routeName), ["Red Line", "Blue Line", "Green Line"]);
    assert.equal(twoChanges.totalStops, 4);
});

test("loop line wraps around without false transfer", () => {
    const loopNet = {
        stations: [
            {id: "L1", name: "North", x: 0, z: -200},
            {id: "L2", name: "East", x: 200, z: 0},
            {id: "L3", name: "South", x: 0, z: 200},
            {id: "L4", name: "West", x: -200, z: 0},
        ],
        routes: [
            {
                id: "circle",
                name: "Circle Line",
                color: "fbc02d",
                circular: true,
                platforms: [
                    {stationId: "L1", y: 64},
                    {stationId: "L2", y: 64},
                    {stationId: "L3", y: 64},
                    {stationId: "L4", y: 64},
                ],
                shape: [[0, 64, -200], [200, 64, 0], [0, 64, 200], [-200, 64, 0], [0, 64, -200]],
            },
        ],
    };

    const trip = planTrip(loopNet, "L4", "L2");
    assert.equal(trip.found, true);
    assert.equal(trip.changes, 0);
    assert.equal(trip.legs.length, 1);
    assert.deepEqual(trip.legs[0].stops, ["L4", "L1", "L2"]);
});

test("one-way line works forward and refuses reverse with nearest reachable stop", () => {
    const oneWayNet = {
        stations: [
            {id: "S1", name: "Start", x: 0, z: 0},
            {id: "S2", name: "Mid", x: 300, z: 0},
            {id: "S3", name: "End", x: 600, z: 0},
        ],
        routes: [
            {
                id: "ow",
                name: "Airport Loop",
                color: "00acc1",
                platforms: [{stationId: "S1", y: 64}, {stationId: "S2", y: 64}, {stationId: "S3", y: 64}],
                shape: [[0, 64, 0], [300, 64, 0], [600, 64, 0]],
            },
        ],
    };

    const forward = planTrip(oneWayNet, "S1", "S3");
    assert.equal(forward.found, true);
    assert.equal(forward.totalStops, 2);

    const reverse = planTrip(oneWayNet, "S3", "S1");
    assert.equal(reverse.found, false);
    assert.equal(reverse.reason, "no-route");
    assert.ok(reverse.nearestReachable);
    assert.equal(reverse.nearestReachable.id, "S3");
});

test("closed station routes around closed interchange and reports no trip when destination is closed", () => {
    const net = makeNetwork();
    // Add an alternative interchange from C to E
    net.routes.push({
        id: "r4",
        name: "Bypass Line",
        color: "ff7043",
        platforms: [{stationId: "C", y: 64}, {stationId: "E", y: 64}],
        shape: [[600, 64, 0], [700, 64, 400]],
    });

    // Close D (the normal interchange to Green Line): A -> B -> C -> E -> F should still work!
    const around = planTrip(net, "A", "F", {closedStationIds: ["D"]});
    assert.equal(around.found, true);
    assert.ok(!around.stationIds.includes("D"));
    assert.ok(around.stationIds.includes("C"));
    assert.ok(around.stationIds.includes("E"));

    // Close destination F: no trip, nearest reachable is E
    const toClosed = planTrip(net, "A", "F", {closedStationIds: ["F"]});
    assert.equal(toClosed.found, false);
    assert.equal(toClosed.reason, "to-closed");
    assert.equal(toClosed.nearestReachable.id, "E");
});

test("disconnected destination returns no trip and names the nearest reachable stop", () => {
    const trip = planTrip(makeNetwork(), "A", "X");
    assert.equal(trip.found, false);
    assert.equal(trip.reason, "no-route");
    // E (700, 400) is closest to X (650, 800) among reachable stations
    assert.equal(trip.nearestReachable.id, "E");
    assert.equal(trip.nearestReachable.name, "Epsilon");
});

test("two stations of one name are routed strictly by id without confusion", () => {
    const dupNet = {
        stations: [
            {id: "north-central", name: "Central", x: 0, z: 0},
            {id: "mid", name: "Midtown", x: 250, z: 0},
            {id: "south-central", name: "Central", x: 500, z: 0},
        ],
        routes: [
            {
                id: "r",
                name: "Spine Line",
                color: "5e35b1",
                platforms: [
                    {stationId: "north-central", y: 64},
                    {stationId: "mid", y: 64},
                    {stationId: "south-central", y: 64},
                ],
                shape: [[0, 64, 0], [250, 64, 0], [500, 64, 0]],
            },
        ],
    };

    const trip = planTrip(dupNet, "north-central", "south-central");
    assert.equal(trip.found, true);
    assert.equal(trip.sameStation, false);
    assert.equal(trip.totalStops, 2);
    assert.deepEqual(trip.legs[0].stops, ["north-central", "mid", "south-central"]);

    // resolveStationParam prefers explicit id over ambiguous name
    const resolved = resolveStationParam(dupNet, "south-central", "Central");
    assert.equal(resolved.id, "south-central");
});

test("never fabricates a time estimate when coordinates and timing data are absent", () => {
    const abstractNet = {
        stations: [
            {id: "1", name: "One"},
            {id: "2", name: "Two"},
            {id: "3", name: "Three"},
        ],
        routes: [
            {
                id: "r1",
                name: "Line 1",
                color: "111111",
                platforms: [{stationId: "1"}, {stationId: "2"}, {stationId: "3"}],
            },
        ],
    };

    const trip = planTrip(abstractNet, "1", "3");
    assert.equal(trip.found, true);
    assert.equal(trip.totalStops, 2);
    assert.equal(trip.estimateSeconds, null);
    assert.equal(trip.aboutMinutes, null);
    assert.equal(trip.aboutText, null);
});

test("answers at once on a network of 300 stations", () => {
    // Build a 15 x 20 grid = 300 stations with 15 horizontal lines + 20 vertical lines (both directions = 70 routes)
    const cols = 20;
    const rows = 15;
    const stations = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            stations.push({id: `s-${r}-${c}`, name: `Station ${r}-${c}`, x: c * 250, z: r * 250});
        }
    }
    const routes = [];
    for (let r = 0; r < rows; r++) {
        const plats = [];
        for (let c = 0; c < cols; c++) plats.push({stationId: `s-${r}-${c}`, y: 64});
        routes.push({id: `h-${r}-e`, name: `East-West ${r}`, color: "e53935", platforms: plats});
        routes.push({id: `h-${r}-w`, name: `East-West ${r}`, color: "e53935", platforms: [...plats].reverse()});
    }
    for (let c = 0; c < cols; c++) {
        const plats = [];
        for (let r = 0; r < rows; r++) plats.push({stationId: `s-${r}-${c}`, y: 64});
        routes.push({id: `v-${c}-s`, name: `North-South ${c}`, color: "1e88e5", platforms: plats});
        routes.push({id: `v-${c}-n`, name: `North-South ${c}`, color: "1e88e5", platforms: [...plats].reverse()});
    }

    const net = {stations, routes};
    const t0 = performance.now();
    const trip = planTrip(net, "s-0-0", "s-14-19");
    const elapsed = performance.now() - t0;

    assert.equal(trip.found, true);
    assert.equal(trip.changes, 1);
    assert.equal(trip.totalStops, 33);
    assert.ok(elapsed < 100, `Expected <100ms on 300 stations, took ${elapsed.toFixed(1)}ms`);
});

test("matchNextDeparture finds the soonest non-terminating train for the first leg", () => {
    const now = 100000;
    const response = {
        currentTime: now,
        data: {
            arrivals: [
                {destination: "Other", routeName: "Blue Line", routeNumber: "B2", routeColor: 0x1e88e5, arrival: now + 60000, departure: now + 80000, realtime: true},
                {destination: "Gamma", routeName: "Red Line||East", routeNumber: "R1", routeColor: 0xe53935, arrival: now + 180000, departure: now + 200000, realtime: true, platformName: "2"},
            ],
        },
    };
    const dep = matchNextDeparture(response, now, now, {routeName: "Red Line", routeNumber: "R1", color: "e53935"}, "latin");
    assert.ok(dep);
    assert.equal(dep.destination, "Gamma");
    assert.equal(dep.countdown, "3 min");
    assert.equal(dep.platform, "2");
});
