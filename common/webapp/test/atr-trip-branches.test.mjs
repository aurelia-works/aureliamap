/* "Next train" has to count every train that serves the trip, whichever route of the line it runs. */
import assert from "node:assert/strict";
import test from "node:test";
import {matchNextDeparture, planTrip} from "../src/js/atr/AtrTrips.mjs";

const NOW = 1_000_000;
const station = (name, i) => ({id: name, name, x: i * 100, y: 64, z: 0});
const route = (id, stops, more = {}) => ({id, name: "Red", color: "ff0000", platforms: stops.map(stationId => ({stationId, name: "1"})), ...more});

/** Destinations of the line that count as a next train for the trip. */
function shown(routes, from, to) {
    const names = [...new Set(routes.flatMap(r => r.platforms.map(p => p.stationId)))];
    const trip = planTrip({stations: names.map(station), routes}, from, to);
    assert.equal(trip.legs.length, 1);
    return names.filter(destination => matchNextDeparture({currentTime: NOW, data: {currentTime: NOW, arrivals: [
        {routeName: "Red", destination, platformName: "1", arrival: NOW + 60_000, departure: NOW + 70_000, realtime: true},
    ]}}, NOW, NOW, trip.legs[0]));
}

const fork = [route("main", ["Ash", "Birch", "Cedar"]), route("branch", ["Ash", "Birch", "Dale"]), route("back", ["Cedar", "Birch", "Ash"]), route("branch back", ["Dale", "Birch", "Ash"])];

test("on the shared part of a forked line both branches count, and trains back do not", () => {
    assert.deepEqual(shown(fork, "Ash", "Birch"), ["Birch", "Cedar", "Dale"]);
    assert.deepEqual(shown(fork, "Cedar", "Birch"), ["Ash", "Birch"]);
});

test("branches told apart by the text after the line's name both count, and the way back does not", () => {
    const routes = [route("a", ["Ash", "Birch", "Cedar"], {name: "Red||Cedar"}), route("b", ["Ash", "Birch", "Dale"], {name: "Red||Dale"}), route("c", ["Dale", "Birch", "Ash"], {name: "Red||Ash"})];
    const arrival = (routeName, destination, minutes) => ({routeName, destination, platformName: "1", arrival: NOW + minutes * 60_000, departure: NOW + minutes * 60_000 + 10_000, realtime: true});
    const next = (from, to) => {
        const network = {stations: ["Ash", "Birch", "Cedar", "Dale"].map(station), routes};
        const arrivals = [arrival("Red||Ash", "Ash", 1), arrival("Red||Dale", "Dale", 2), arrival("Red||Cedar", "Cedar", 12)];
        return matchNextDeparture({currentTime: NOW, data: {currentTime: NOW, arrivals}}, NOW, NOW, planTrip(network, from, to).legs[0]).destination;
    };
    assert.equal(next("Ash", "Birch"), "Dale");
    assert.equal(next("Birch", "Cedar"), "Cedar");
    assert.equal(next("Birch", "Ash"), "Ash");
});

test("past the fork only the branch of the trip counts", () => {
    assert.deepEqual(shown(fork, "Birch", "Dale"), ["Dale"]);
    assert.deepEqual(shown(fork, "Birch", "Ash"), ["Ash"]);
});

test("a ring counts across its first station, flagged as a ring or not", () => {
    assert.deepEqual(shown([route("ring", ["Ash", "Birch", "Cedar", "Ash"])], "Cedar", "Birch"), ["Ash", "Birch", "Cedar"]);
    assert.deepEqual(shown([route("ring", ["Ash", "Birch", "Cedar"], {circular: true})], "Cedar", "Birch"), ["Ash", "Birch", "Cedar"]);
});
