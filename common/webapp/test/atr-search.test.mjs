import {test} from "node:test";
import assert from "node:assert/strict";
import {collectPlaces, editDistance, foldText, searchNetwork} from "../src/js/atr/AtrSearch.mjs";

const sampleNetwork = {
    stations: [
        {id: "s1", name: "奧蕾莉亞中央車站|Aurelia Centraal", x: 0, z: 0, routes: ["r1", "r2"]},
        {id: "s2", name: "Châtelet–Les Halles", x: 400, z: 100, routes: ["r1"]},
        {id: "s3", name: "Café Quarter|Kaffeeviertel", x: 800, z: 200, routes: ["r2"]},
        {id: "s4", name: "Harbour", x: 100, z: 600, routes: ["r1"]},
        {id: "s5", name: "Harbour", x: -500, z: -300, routes: ["r2"]},
    ],
    routes: [
        {
            id: "r1",
            name: "Red Line||Northbound",
            number: "M1",
            color: "e53935",
            hidden: false,
            platforms: [
                {stationId: "s1", y: 64},
                {stationId: "s2", y: 64},
                {stationId: "s4", y: 64},
            ],
            shape: [[0, 64, 0], [400, 64, 100], [100, 64, 600]],
        },
        {
            id: "r1b",
            name: "Red Line||Southbound",
            number: "M1",
            color: "e53935",
            hidden: false,
            platforms: [
                {stationId: "s4", y: 64},
                {stationId: "s2", y: 64},
                {stationId: "s1", y: 64},
            ],
            shape: [[100, 64, 600], [400, 64, 100], [0, 64, 0]],
        },
        {
            id: "r2",
            name: "Blue Express||Eastbound",
            number: "E2",
            color: "1e88e5",
            hidden: false,
            platforms: [
                {stationId: "s1", y: 70},
                {stationId: "s3", y: 70},
                {stationId: "s5", y: 70},
            ],
            shape: [[0, 70, 0], [800, 70, 200], [-500, 70, -300]],
        },
    ],
};

const samplePlaces = [
    {id: "poi:town-hall", name: "Town Hall", subtitle: "Landmarks", x: 50, y: 68, z: -40},
    {id: "poi:observatory", name: "Zürich Observatory", subtitle: "Landmarks", x: 900, y: 120, z: 300},
];

test("foldText strips accents and punctuation", () => {
    assert.equal(foldText("Châtelet–Les Halles"), "chatelet les halles");
    assert.equal(foldText("Café Quarter"), "cafe quarter");
    assert.equal(foldText("Zürich"), "zurich");
});

test("editDistance handles substitutions and transpositions", () => {
    assert.equal(editDistance("centraal", "central", 2), 1);
    assert.equal(editDistance("aurelia", "aureila", 2), 1);
    assert.equal(editDistance("harbor", "harbour", 2), 1);
});

test("searchNetwork matches stations, lines and places forgiving of accents and spelling", () => {
    const chatelet = searchNetwork("chatelet", sampleNetwork, samplePlaces);
    assert.equal(chatelet[0].type, "station");
    assert.equal(chatelet[0].id, "s2");

    const typo = searchNetwork("aurela cental", sampleNetwork, samplePlaces);
    assert.equal(typo[0].type, "station");
    assert.equal(typo[0].id, "s1");

    const cafe = searchNetwork("cafe", sampleNetwork, samplePlaces);
    assert.equal(cafe[0].type, "station");
    assert.equal(cafe[0].id, "s3");

    const line = searchNetwork("red line", sampleNetwork, samplePlaces);
    const lineHit = line.find(r => r.type === "line");
    assert.ok(lineHit);
    assert.equal(lineHit.name, "Red Line");
    // Both directions collapsed into a single line result
    assert.equal(line.filter(r => r.type === "line" && r.name === "Red Line").length, 1);

    const place = searchNetwork("zurich", sampleNetwork, samplePlaces);
    assert.equal(place[0].type, "place");
    assert.equal(place[0].name, "Zürich Observatory");
});

test("searchNetwork disambiguates two stations with the same name", () => {
    const hits = searchNetwork("harbor", sampleNetwork, samplePlaces);
    const harbours = hits.filter(h => h.type === "station" && h.name === "Harbour");
    assert.equal(harbours.length, 2);
    assert.notEqual(harbours[0].subtitle, harbours[1].subtitle);
});

test("collectPlaces walks BlueMap marker sets and skips ATR and player sets", () => {
    const root = {
        id: "root",
        markerSets: [
            {id: "atr-stations", label: "ATR stations", markers: [{id: "a", label: "Skip Me", position: {x: 1, y: 2, z: 3}}], markerSets: []},
            {id: "bm-players", label: "Players", markers: [{id: "p", label: "Steve", position: {x: 1, y: 2, z: 3}}], markerSets: []},
            {id: "landmarks", label: "Landmarks", markers: [{id: "m1", label: "Grand Clock", position: {x: 10, y: 70, z: 20}}], markerSets: []},
        ],
        markers: [],
    };
    const places = collectPlaces(root);
    assert.equal(places.length, 1);
    assert.equal(places[0].name, "Grand Clock");
    assert.equal(places[0].subtitle, "Landmarks");
});
