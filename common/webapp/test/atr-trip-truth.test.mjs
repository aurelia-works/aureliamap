/*
 * What the trip card says has to be true: the right direction, no guessed time, no frozen countdown,
 * and nothing at all about trains on a map without a railway.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {build} from "esbuild";
import {matchNextDeparture, planTrip, sliceLegShape} from "../src/js/atr/AtrTrips.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

function line({eastPlatform = "1", westPlatform = "2", east = "Red Line||East", west = "Red Line||West"} = {}) {
    const stations = ["A", "B", "C"].map((id, i) => ({id, name: `${id} Town`, x: i * 1000, z: 0, routes: ["e", "w"]}));
    const stop = (id, name) => ({stationId: id, name, x: "ABC".indexOf(id) * 1000, y: 64, z: 0});
    const shape = [[0, 64, 0], [1000, 64, 0], [2000, 64, 0]];
    return {stations, routes: [
        {id: "e", name: east, number: "1", color: "FF0000", shape, platforms: ["A", "B", "C"].map(id => stop(id, eastPlatform))},
        {id: "w", name: west, number: "1", color: "FF0000", shape: [...shape].reverse(), platforms: ["C", "B", "A"].map(id => stop(id, westPlatform))},
    ]};
}

const NOW = 1e12;
const arrival = (routeName, destination, platformName, seconds) => ({
    destination, routeName, routeNumber: "1", routeColor: 0xFF0000, platformName, realtime: true,
    arrival: NOW + seconds * 1000, departure: NOW + (seconds + 15) * 1000,
});
const answer = (...arrivals) => ({currentTime: NOW, data: {arrivals}});

test("the next train goes the right way", () => {
    for (const [what, network, back, there] of [
        ["named directions", line(), "Red Line||West", "Red Line||East"],
        ["platforms only", line({east: "Red Line", west: "Red Line"}), "Red Line", "Red Line"],
        ["one shared platform", line({east: "Red Line", west: "Red Line", westPlatform: "1"}), "Red Line", "Red Line"],
    ]) {
        const leg = planTrip(network, "B", "C").legs[0];
        const westPlatform = network.routes[1].platforms[0].name;
        const next = matchNextDeparture(answer(arrival(back, "A Town", westPlatform, 60), arrival(there, "C Town", "1", 480)), NOW, NOW, leg);
        assert.equal(next.destination, "C Town", what);
        assert.equal(matchNextDeparture(answer(arrival(back, "A Town", westPlatform, 60)), NOW, NOW, leg), null, what);
    }
});

test("another line of the same colour and number is not the next train", () => {
    const leg = planTrip(line(), "B", "C").legs[0];
    assert.equal(matchNextDeparture(answer(arrival("Airport Express", "C Town", "1", 60)), NOW, NOW, leg), null);
});

test("a time is only said when the server measured every part of the trip", () => {
    const network = line();
    assert.equal(planTrip(network, "A", "C").aboutText, null);
    network.routes[0].durations = [100];
    assert.equal(planTrip(network, "A", "C").aboutText, null);
    network.routes[0].durations = [100, 140];
    assert.equal(planTrip(network, "A", "C").aboutText, "about 4 min");
});

test("the trip is drawn where the server says the platforms are", () => {
    const route = {...line().routes[0], shape: [[0, 64, 0], [1000, 64, 0], [1000, 64, 500], [1000, 64, 0], [2000, 64, 0]], calls: [0, 3, 4]};
    assert.deepEqual(sliceLegShape(route, "B", "C", new Map()), [[1000, 64, 0], [2000, 64, 0]]);
});

test("a train for the other branch, or one that turns back before the stop, is not the next train", () => {
    const names = {A: "Ash", B: "Birch", C: "Cedar", D: "Dale", E: "Elm"};
    const stations = Object.entries(names).map(([id, name], i) => ({id, name, x: i * 500, z: 0}));
    const route = (id, stops) => ({id, name: "Red Line", number: "1", color: "FF0000", platforms: [...stops].map(stationId => ({stationId, name: "1", y: 64}))});
    const network = {stations, routes: [route("elm", "ABCE"), route("dale", "ABD"), route("short", "ABC")]};
    const leg = planTrip(network, "A", "E").legs[0];
    const next = (...to) => matchNextDeparture(answer(...to.map((name, i) => arrival("Red Line", name, "1", 60 * (i + 1)))), NOW, NOW, leg)?.destination;
    assert.equal(next("Dale", "Cedar", "Elm"), "Elm");
    assert.equal(next("Dale"), undefined);
    assert.equal(next("Elm via the harbour"), "Elm via the harbour", "a text of the owner's own says nothing against it");
});

test("two stations of one name at both ends don't hide the train", () => {
    const network = line();
    network.stations[0].name = network.stations[2].name = "Central";
    const leg = planTrip(network, "B", "C").legs[0];
    assert.equal(matchNextDeparture(answer(arrival("Red Line||East", "Central", "1", 60)), NOW, NOW, leg)?.destination, "Central");
});

/** The real layer with a stand-in page, in which only time and the server are made up. */
async function withLayer(t, {search = "", fetch}) {
    const folder = await mkdtemp(join(tmpdir(), "atr-layer-"));
    t.after(() => rm(folder, {recursive: true, force: true}));
    const outfile = join(folder, "layer.mjs");
    await build({
        entryPoints: [join(root, "src/js/atr/AtrLayer.js")], bundle: true, format: "esm", platform: "node", outfile, logLevel: "error",
        plugins: [{name: "three", setup: b => b.onResolve({filter: /^three\/examples\/jsm\//}, a => ({path: join(root, "node_modules", a.path.replace(/(\.js)?$/, ".js"))}))}],
    });
    const element = () => ({getContext: () => new Proxy({}, {get: () => () => ({data: [0, 0, 0, 0]})}), addEventListener() {}, style: {}, classList: {add() {}, remove() {}}, innerHTML: "", dataset: {}});
    const page = {
        window: {location: {search, protocol: "http:", hostname: "server", href: "http://server/" + search}, innerWidth: 1280, innerHeight: 720, history: {}},
        history: {replaceState() {}},
        document: {addEventListener() {}, createElement: element, body: {appendChild() {}}, querySelector: () => null, querySelectorAll: () => []},
        localStorage: {getItem: () => null, setItem() {}},
        requestAnimationFrame: () => 0,
        fetch: async (url, options) => ({ok: true, json: async () => fetch(String(url), options)}),
    };
    const before = Object.fromEntries(Object.keys(page).map(name => [name, globalThis[name]]));
    Object.assign(globalThis, page);
    t.after(() => Object.assign(globalThis, before));
    t.mock.method(console, "warn", () => {});
    const {AtrLayer} = await import(pathToFileURL(outfile));
    const ui = {available: false, networkReady: false, networkVersion: 0, serverOffline: false, fromId: null, toId: null, activeTrip: null, tripResult: null, nextDeparture: null};
    const layer = new AtrLayer({appState: {atr: {}, atrUi: ui, controls: {state: "flat"}}, mapViewer: {markers: {markerSets: new Map(), add() {}}, redraw() {}}});
    layer.drawNetwork = () => {};
    layer.drawVehicles = () => {};
    t.after(() => layer.stop());
    return {layer, ui};
}
const world = {data: {id: "world"}};
const away = () => { throw new TypeError("Failed to fetch"); };
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("a map without a railway says nothing about trains", async t => {
    const {layer, ui} = await withLayer(t, {fetch: away});
    await layer.setMap(world);
    assert.equal(ui.serverOffline, false);
    assert.equal(ui.available, false);
});

test("a railway without a station shows no search for stations", async t => {
    const {layer, ui} = await withLayer(t, {fetch: url => ({data: url.includes("network") ? {stations: [], routes: []} : {dimensions: ["minecraft/overworld"], vehicles: []}})});
    await layer.setMap(world);
    assert.equal(ui.available, false);
});

test("a train server somebody set is missed, and found again", async t => {
    t.mock.timers.enable({apis: ["setInterval"]});
    let up = false;
    const {layer, ui} = await withLayer(t, {search: "?atr=http://trains", fetch: url => {
        if (!up) away();
        return {data: url.includes("network") ? line() : {dimensions: ["minecraft/overworld"], vehicles: []}};
    }});
    await layer.setMap(world);
    assert.equal(ui.serverOffline, true);
    up = true;
    t.mock.timers.tick(60000);
    await settle();
    assert.deepEqual([ui.serverOffline, ui.available], [false, true]);
});

test("the countdown runs on, and ends when the server is gone", async t => {
    t.mock.timers.enable({apis: ["setInterval", "Date"], now: NOW});
    let up = true;
    const {layer, ui} = await withLayer(t, {fetch: url => {
        if (!up) away();
        if (url.includes("arrivals")) return answer(arrival("Red Line||East", "C Town", "1", 100));
        return {data: url.includes("network") ? line() : {dimensions: ["minecraft/overworld"], vehicles: []}};
    }});
    await layer.setMap(world);
    Object.assign(ui, {fromId: "B", toId: "C"});
    layer.computeTrip(false);
    await settle();
    assert.equal(ui.nextDeparture.countdown, "2 min");
    up = false;
    t.mock.timers.tick(45000);
    await settle();
    assert.equal(ui.nextDeparture.countdown, "1 min");
    t.mock.timers.tick(80000);
    await settle();
    assert.equal(ui.nextDeparture, null, "a train that left is not the next one");
    layer.clearTrip();
    assert.equal(layer.departures, null);
});

test("a line's name can't put anything into the page", async t => {
    const network = line({east: "<img src=x onerror=alert(1)> & Sons"});
    const {layer, ui} = await withLayer(t, {fetch: url => ({data: url.includes("network") ? network : {dimensions: ["minecraft/overworld"], vehicles: [], arrivals: []}})});
    delete layer.drawNetwork;
    let drawn = {};
    layer.lineSet.updateMarkersFromData = lines => { drawn = lines; };
    layer.stationSet.updateMarkersFromData = () => {};
    await layer.setMap(world);
    Object.assign(ui, {fromId: "A", toId: "C"});
    layer.computeTrip(false);
    const labels = Object.entries(drawn).map(([, marker]) => marker.label);
    assert.ok(Object.keys(drawn).includes("trip-leg-0") && labels.length >= 2);
    assert.ok(labels.every(label => !label.includes("<")), labels.join());
    assert.ok(labels.some(label => label.includes("& Sons")), "and a plain & stays one");
});
