import {test} from "node:test";
import assert from "node:assert/strict";
import {AtrArrivalsPanel} from "../src/js/atr/AtrArrivalsPanel.js";

function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return {promise, resolve};
}

test("reopening the same station ignores responses from its previous panel session", async () => {
    const previous = globalThis.document;
    const host = {appendChild(element) { element.parentNode = this; }};
    globalThis.document = {
        createElement: () => ({addEventListener() {}, hidden: false, innerHTML: ""}),
        querySelector: () => host,
        addEventListener() {},
    };
    const requests = [];
    const panel = new AtrArrivalsPanel({
        settings: {nameMode: "latin"}, network: null,
        fetchJson() {
            const request = deferred();
            requests.push(request);
            return request.promise;
        },
    });
    try {
        panel.open("123");
        panel.close();
        panel.open("123");
        const newest = {currentTime: 0, data: {arrivals: []}};
        requests[1].resolve(newest);
        await Promise.resolve();
        requests[0].resolve({currentTime: -100, data: {arrivals: []}});
        await Promise.resolve();
        assert.equal(panel.response, newest);

        // A slow older poll must not overwrite the newer one.
        const olderPoll = panel.refresh();
        const newerPoll = panel.refresh();
        const latest = {currentTime: 100, data: {arrivals: []}};
        requests[3].resolve(latest);
        await newerPoll;
        requests[2].resolve(newest);
        await olderPoll;
        assert.equal(panel.response, latest);
    } finally {
        panel.close();
        globalThis.document = previous;
    }
});
