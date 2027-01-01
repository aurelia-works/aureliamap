/*
 * AureliaMap: the ATR (MTR) layer. Draws routes along their rails, stations with labels and live trains,
 * and opens an arrivals panel when a station is clicked. Data comes from the ATR server's webserver:
 *   /atr/api/map/network   stations, routes and route shapes (ATR, cached 60 s on the server)
 *   /atr/api/map/vehicles  live vehicle positions (ATR, cached 1 s)
 *   /mtr/api/map/arrivals  arrivals at a station (MTR core)
 */
import {MarkerSet} from "../markers/MarkerSet";
import {MathUtils, Vector3} from "three";
import {animate, EasingFunctions} from "../util/Utils";
import {AtrArrivalsPanel} from "./AtrArrivalsPanel";
import {escapeHtml, markerLabel, pickName, routeKey} from "./AtrNames.mjs";
import {splitShape} from "./AtrShape.mjs";
import {collectPlaces, searchNetwork} from "./AtrSearch.mjs";
import {matchNextDeparture, planTrip, resolveStationParam} from "./AtrTrips.mjs";

export const ATR_MARKER_SETS = ["atr-lines", "atr-stations", "atr-trains"];

const STORAGE_KEY = "aureliamap-atr";
const NETWORK_INTERVAL = 60 * 1000;
const VEHICLES_INTERVAL = 1000;
const DEPARTURES_INTERVAL = 10 * 1000;

export const ATR_DEFAULTS = Object.freeze({
    enabled: true,
    lines: true,
    lineWidth: 4,
    lineOpacity: 0.9,
    straightLines: false,
    stations: true,
    labelDistance: 1,
    labelColor: "#ffffff",
    trains: true,
    trainSize: 1,
    trainColor: "",
    nameMode: "latin",
    apiUrl: "",
});

export class AtrLayer {

    /**
     * @param app {BlueMapApp}
     */
    constructor(app) {
        this.app = app;
        this.settings = app.appState.atr;
        this.ui = app.appState.atrUi;
        Object.assign(this.settings, ATR_DEFAULTS, loadSettings());

        this.lineSet = new MarkerSet("atr-lines", {label: "ATR lines", toggleable: false, sorting: -30});
        this.stationSet = new MarkerSet("atr-stations", {label: "ATR stations", toggleable: false, sorting: -20});
        this.trainSet = new MarkerSet("atr-trains", {label: "ATR trains", toggleable: false, sorting: -10});

        this.network = null;
        this.dimensions = null;
        this.dimension = 0;
        this.trainMotion = new Map();
        this.vehicleData = new Map();
        this.followedTrainId = null;
        this._followFlying = false;
        this._lastFollowPos = null;
        this.timers = [];
        this.run = 0;
        this.departures = null;
        this.tripFromParamApplied = false;
        this.panel = new AtrArrivalsPanel(this);

        this.onClick = event => {
            const trainEl = event.target.closest && event.target.closest(".atr-train");
            if (trainEl && trainEl.dataset.id) {
                event.stopPropagation();
                this.followTrain(trainEl.dataset.id);
                return;
            }
            const element = event.target.closest && event.target.closest(".atr-station");
            if (!element) return;
            event.stopPropagation();
            const stationId = element.dataset.id;
            if (this.ui && this.ui.pickTarget === "from") {
                this.setTripFrom(stationId);
                this.ui.pickTarget = this.ui.toId ? null : "to";
                return;
            }
            if (this.ui && this.ui.pickTarget === "to") {
                this.setTripTo(stationId);
                this.ui.pickTarget = null;
                return;
            }
            this.panel.open(stationId);
        };
        document.addEventListener("click", this.onClick, true);
        document.addEventListener("keydown", event => {
            if (event.key === "Escape" && this.followedTrainId) {
                this.stopFollowingTrain();
            }
        });

        this.animate = this.animate.bind(this);
        requestAnimationFrame(this.animate);
    }

    get apiUrl() {
        const fromQuery = new URLSearchParams(window.location.search).get("atr");
        const url = fromQuery || this.settings.apiUrl || `${window.location.protocol}//${window.location.hostname}:8888`;
        return url.replace(/\/+$/, "");
    }

    /**
     * Called after BlueMap switched maps.
     */
    async setMap(map) {
        this.stop();
        // a later setMap or stop while this one waits on the server cancels it, so only one set of timers runs
        const run = this.run;
        const markers = this.app.mapViewer.markers;
        ATR_MARKER_SETS.forEach(id => markers.markerSets.has(id) || markers.add(this.setById(id)));
        this.lineSet.updateMarkersFromData({});
        this.stationSet.updateMarkersFromData({});
        this.trainSet.updateMarkersFromData({});
        this.trainMotion.clear();
        this.network = null;
        if (this.ui) {
            this.ui.networkReady = false;
            this.ui.serverOffline = false;
        }
        this.applyVisibility();
        if (!map || !this.settings.enabled) return;

        try {
            if (!this.dimensions) {
                const response = await this.fetchJson("/mtr/api/map/stations-and-routes");
                this.dimensions = response.data.dimensions || [];
            }
            if (run !== this.run) return;
            const dimension = Math.max(0, this.dimensions.indexOf(dimensionOfMap(map.data.id)));
            const moved = dimension !== this.dimension;
            this.dimension = dimension;
            // stations of another dimension are not on this map
            if (moved && this.tripFromParamApplied) this.clearTrip();
        } catch (e) {
            if (run !== this.run) return;
            console.warn("ATR layer: no ATR server at " + this.apiUrl, e);
            if (this.markOffline()) this.timers.push(setInterval(() => this.setMap(map), NETWORK_INTERVAL));
            return;
        }

        await this.updateNetwork();
        await this.updateVehicles();
        if (run !== this.run) return;
        this.timers.push(setInterval(() => this.updateNetwork(), NETWORK_INTERVAL));
        this.timers.push(setInterval(() => this.updateVehicles(), VEHICLES_INTERVAL));
    }

    stop() {
        this.run++;
        this.timers.forEach(timer => clearInterval(timer));
        this.timers = [];
        this.stopDepartures();
    }

    /**
     * Says so only where a train server belongs: one that answered before, or one that somebody set. Most BlueMap servers have no railway.
     * @returns {boolean} whether there should be one
     */
    markOffline() {
        const expected = !!this.ui && (this.ui.available || !!this.settings.apiUrl || new URLSearchParams(window.location.search).has("atr"));
        if (expected) this.ui.serverOffline = true;
        return expected;
    }

    setById(id) {
        return id === "atr-lines" ? this.lineSet : id === "atr-stations" ? this.stationSet : this.trainSet;
    }

    fetchJson(path, body) {
        const separator = path.includes("?") ? "&" : "?";
        const url = `${this.apiUrl}${path}${separator}dimension=${this.dimension}`;
        return fetch(url, body ? {method: "POST", body: JSON.stringify(body)} : undefined).then(response => {
            if (!response.ok) throw new Error(`${url}: ${response.status}`);
            return response.json();
        });
    }

    async updateNetwork() {
        try {
            const response = await this.fetchJson("/atr/api/map/network");
            this.network = response.data;
            if (this.ui) {
                this.ui.serverOffline = false;
                this.ui.networkReady = true;
                this.ui.available = this.network.stations.length > 0;
                this.ui.networkVersion++;
            }
            if (!this.tripFromParamApplied) {
                this.tripFromParamApplied = true;
                this.applyTripFromUrl();
            } else if (this.ui && this.ui.fromId && this.ui.toId) {
                this.computeTrip(false);
            }
            this.drawNetwork();
        } catch (e) {
            console.warn("ATR layer: network update failed", e);
            this.markOffline();
        }
    }

    async updateVehicles() {
        if (!this.settings.enabled || !this.settings.trains) return;
        try {
            const response = await this.fetchJson("/atr/api/map/vehicles");
            if (this.ui) this.ui.serverOffline = false;
            this.drawVehicles(response.data.vehicles);
        } catch (e) {
            console.warn("ATR layer: vehicle update failed", e);
            this.markOffline();
        }
    }

    search(query, limit = 10) {
        const places = collectPlaces(this.app.mapViewer && this.app.mapViewer.markers && this.app.mapViewer.markers.data);
        return searchNetwork(query, this.network, places, this.settings.nameMode, limit);
    }

    flyTo(x, y, z, targetDistance = 200, duration = 550) {
        const cm = this.app.mapViewer && this.app.mapViewer.controlsManager;
        if (!cm) return;
        this.stopFollowingTrain();
        if (this.app.viewAnimation) this.app.viewAnimation.cancel();
        if (this.app.mapControls && this.app.mapControls.stopFollowingPlayerMarker) {
            this.app.mapControls.stopFollowingPlayerMarker();
        }

        const startX = cm.position.x;
        const startY = cm.position.y;
        const startZ = cm.position.z;
        const startDist = cm.distance;
        const minDist = this.app.mapControls ? this.app.mapControls.minDistance : 5;
        const maxDist = this.app.mapControls ? this.app.mapControls.maxDistance : 100000;
        const clampedDist = MathUtils.clamp(targetDistance, minDist, maxDist);

        this.app.viewAnimation = animate(p => {
            const ep = EasingFunctions.easeInOutQuad(p);
            cm.position.x = MathUtils.lerp(startX, x, ep);
            cm.position.z = MathUtils.lerp(startZ, z, ep);
            if (this.app.appState.controls.state === "free" && typeof y === "number") {
                cm.position.y = MathUtils.lerp(startY, y + 6, ep);
            }
            if (this.app.appState.controls.state !== "free") {
                cm.distance = MathUtils.lerp(startDist, clampedDist, ep);
            }
        }, duration, finished => {
            if (finished) {
                this.app.updatePageAddress();
                this.app.mapViewer.updateLoadedMapArea();
            }
        });
    }

    frameBounds(points, duration = 600) {
        if (!points || points.length === 0) return;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sumY = 0, countY = 0;
        for (const pt of points) {
            const x = Array.isArray(pt) ? pt[0] : pt.x;
            const y = Array.isArray(pt) ? pt[1] : pt.y;
            const z = Array.isArray(pt) ? pt[2] : pt.z;
            if (typeof x !== "number" || typeof z !== "number") continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
            if (typeof y === "number") {
                sumY += y;
                countY++;
            }
        }
        if (!Number.isFinite(minX)) return;
        const cx = (minX + maxX) / 2;
        const cz = (minZ + maxZ) / 2;
        const cy = countY ? sumY / countY : 64;
        const dx = maxX - minX;
        const dz = maxZ - minZ;
        const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
        const vh = typeof window !== "undefined" ? window.innerHeight : 720;
        const aspect = vw / Math.max(1, vh);
        const horizSpan = aspect < 1 ? dx / Math.max(0.45, aspect) : dx;
        const span = Math.max(horizSpan, dz * 1.15);
        const padFactor = aspect < 1 ? 2 : 1.35;
        const targetDist = Math.max(220, span * padFactor + 180);
        // names stand to the right of their dot, which on a phone takes a third of the width
        const xOffset = aspect < 1 ? span * 0.22 : 0;
        // On mobile portrait, shift target slightly north so the trip sits cleanly below the top card
        const zOffset = aspect < 1 ? -span * 0.12 : 0;
        this.flyTo(cx + xOffset, cy, cz + zOffset, targetDist, duration);
    }

    selectSearchResult(item) {
        if (!item) return;
        if (item.type === "station") {
            this.flyTo(item.x, item.y, item.z, 190);
            this.panel.open(item.id);
        } else if (item.type === "line") {
            if (item.points && item.points.length) {
                this.frameBounds(item.points);
            }
        } else if (item.type === "place") {
            this.flyTo(item.x, item.y, item.z, 180);
        }
    }

    stationById(id) {
        if (!this.network || !id) return null;
        return this.network.stations.find(s => s.id === id) || null;
    }

    stationLabel(id) {
        const s = this.stationById(id);
        return s ? pickName(s.name, this.settings.nameMode) : "";
    }

    applyTripFromUrl() {
        if (!this.network || !this.ui) return;
        const params = new URLSearchParams(window.location.search);
        const from = resolveStationParam(this.network, params.get("fromId"), params.get("from"), this.settings.nameMode);
        const to = resolveStationParam(this.network, params.get("toId"), params.get("to"), this.settings.nameMode);
        if (from) this.ui.fromId = from.id;
        if (to) this.ui.toId = to.id;
        if (from && to) {
            this.computeTrip(false);
            // Wait a tick so BlueMapApp.loadPageAddress finishes setting initial coordinates before framing
            setTimeout(() => {
                if (this.ui && this.ui.activeTrip) {
                    this.frameTrip(this.ui.activeTrip);
                }
            }, 80);
        }
    }

    syncTripUrl() {
        if (!this.ui || typeof window === "undefined" || !window.history) return;
        const url = new URL(window.location.href);
        const from = this.stationById(this.ui.fromId);
        const to = this.stationById(this.ui.toId);
        const nameMode = this.settings.nameMode;
        const stations = (this.network && this.network.stations) || [];

        const isDuplicateName = (station) => {
            if (!station) return false;
            const n = pickName(station.name, nameMode).toLowerCase();
            return stations.filter(s => pickName(s.name, nameMode).toLowerCase() === n).length > 1;
        };

        if (from) {
            url.searchParams.set("from", pickName(from.name, nameMode));
            if (isDuplicateName(from)) url.searchParams.set("fromId", from.id);
            else url.searchParams.delete("fromId");
        } else {
            url.searchParams.delete("from");
            url.searchParams.delete("fromId");
        }

        if (to) {
            url.searchParams.set("to", pickName(to.name, nameMode));
            if (isDuplicateName(to)) url.searchParams.set("toId", to.id);
            else url.searchParams.delete("toId");
        } else {
            url.searchParams.delete("to");
            url.searchParams.delete("toId");
        }

        history.replaceState(undefined, undefined, url.pathname + url.search + url.hash);
    }

    setTripFrom(stationId) {
        if (!this.ui) return;
        this.ui.fromId = stationId || null;
        this.syncTripUrl();
        if (this.ui.fromId && this.ui.toId) {
            this.panel.close();
            this.computeTrip(true);
        } else {
            this.ui.tripResult = null;
            this.ui.activeTrip = null;
            this.stopDepartures();
            this.drawNetwork();
        }
    }

    setTripTo(stationId) {
        if (!this.ui) return;
        this.ui.toId = stationId || null;
        this.syncTripUrl();
        if (this.ui.fromId && this.ui.toId) {
            this.panel.close();
            this.computeTrip(true);
        } else {
            this.ui.tripResult = null;
            this.ui.activeTrip = null;
            this.stopDepartures();
            this.drawNetwork();
        }
    }

    swapTrip() {
        if (!this.ui) return;
        const prevFrom = this.ui.fromId;
        this.ui.fromId = this.ui.toId;
        this.ui.toId = prevFrom;
        this.syncTripUrl();
        if (this.ui.fromId && this.ui.toId) {
            this.computeTrip(true);
        } else {
            this.ui.tripResult = null;
            this.ui.activeTrip = null;
            this.stopDepartures();
            this.drawNetwork();
        }
    }

    clearTrip() {
        if (!this.ui) return;
        this.ui.fromId = null;
        this.ui.toId = null;
        this.ui.tripResult = null;
        this.ui.activeTrip = null;
        this.ui.pickTarget = null;
        this.stopDepartures();
        this.syncTripUrl();
        this.drawNetwork();
    }

    frameTrip(trip) {
        if (!trip || !trip.legs) return;
        const pts = [];
        for (const leg of trip.legs) {
            if (leg.shapeSlice && leg.shapeSlice.length) {
                pts.push(...leg.shapeSlice);
            }
            for (const sid of leg.stops) {
                const st = this.stationById(sid);
                if (st && typeof st.x === "number" && typeof st.z === "number") {
                    pts.push([st.x, 64, st.z]);
                }
            }
        }
        this.frameBounds(pts);
    }

    computeTrip(shouldFrame = true) {
        if (!this.network || !this.ui || !this.ui.fromId || !this.ui.toId) return;
        const result = planTrip(this.network, this.ui.fromId, this.ui.toId, {nameMode: this.settings.nameMode});
        this.ui.tripResult = result;
        this.ui.activeTrip = result.found && !result.sameStation ? result : null;
        this.drawNetwork();
        if (shouldFrame && this.ui.activeTrip) this.frameTrip(this.ui.activeTrip);
        this.startDepartures();
    }

    /**
     * Keeps "Next train" true: asks the server every 10 s and counts down in between, also while the server is away.
     */
    startDepartures() {
        const trip = this.ui.activeTrip;
        const key = trip && `${trip.fromId} ${trip.legs[0].routeId}`;
        if (key && this.departures && this.departures.key === key) {
            this.departures.leg = trip.legs[0];
            return;
        }
        this.stopDepartures();
        if (!key) return;
        const departures = this.departures = {key, stationId: trip.fromId, leg: trip.legs[0], response: null, receivedAt: 0, sequence: 0, accepted: 0, timers: []};
        this.refreshDepartures(departures);
        departures.timers.push(setInterval(() => this.refreshDepartures(departures), DEPARTURES_INTERVAL));
        departures.timers.push(setInterval(() => this.showDeparture(departures), 1000));
    }

    stopDepartures() {
        if (this.departures) this.departures.timers.forEach(timer => clearInterval(timer));
        this.departures = null;
        if (this.ui) this.ui.nextDeparture = null;
    }

    async refreshDepartures(departures) {
        const request = ++departures.sequence;
        try {
            const response = await this.fetchJson("/mtr/api/map/arrivals", {stationIdsHex: [departures.stationId], maxCountPerPlatform: 5});
            if (request < departures.accepted) return;
            departures.accepted = request;
            departures.response = response;
            departures.receivedAt = Date.now();
        } catch (e) {
            console.warn("ATR layer: departures failed", e);
        }
        this.showDeparture(departures);
    }

    showDeparture(departures) {
        if (departures !== this.departures) return;
        this.ui.nextDeparture = matchNextDeparture(departures.response, departures.receivedAt, Date.now(), departures.leg, this.settings.nameMode);
    }

    /**
     * Re-applies every setting (called from the settings menu).
     */
    applySettings() {
        saveSettings(this.settings);
        this.applyVisibility();
        if (this.settings.enabled && this.timers.length === 0 && this.app.mapViewer.map) {
            this.setMap(this.app.mapViewer.map);
            return;
        }
        if (!this.settings.enabled) this.stop();
        this.drawNetwork();
        this.app.mapViewer.redraw();
    }

    applyVisibility() {
        this.lineSet.visible = this.settings.enabled && this.settings.lines;
        this.stationSet.visible = this.settings.enabled && this.settings.stations;
        this.trainSet.visible = this.settings.enabled && this.settings.trains;
    }

    drawNetwork() {
        if (!this.network) return;
        const settings = this.settings;
        const stationHeights = new Map();
        const lines = {};
        const activeTrip = this.ui && this.ui.activeTrip;
        const tripStationSet = activeTrip ? new Set(activeTrip.stationIds) : null;
        const tripKeyStations = activeTrip
            ? new Set([activeTrip.fromId, activeTrip.toId, ...activeTrip.legs.map(l => l.toId)])
            : null;

        this.network.routes.forEach(route => {
            route.platforms.forEach(platform => {
                const heights = stationHeights.get(platform.stationId) || [];
                heights.push(platform.y);
                stationHeights.set(platform.stationId, heights);
            });
            if (route.hidden || route.shape.length < 2) return;
            if (!activeTrip && !(this.ui && this.ui.tripResult) && !routeOnPlan(route)) return;

            const muted = !!activeTrip;
            const color = muted || route.suspended ? {r: 128, g: 128, b: 128} : hexToRgb(route.color);
            const baseOpacity = muted ? Math.min(0.24, settings.lineOpacity * 0.28) : settings.lineOpacity;
            const baseWidth = muted ? Math.max(1.5, settings.lineWidth * 0.55) : settings.lineWidth;
            const label = markerLabel((route.suspended ? "Suspended: " : "") + pickName(route.name, settings.nameMode));
            // where no rails were found between two platforms the server sends a straight line, which would cut across the map
            splitShape(route.shape, route.straight).forEach((run, index) => {
                if (run.straight && !settings.straightLines) return;
                lines[`${route.id}-${index}`] = {
                    type: "line",
                    label,
                    position: {x: run.points[0][0], y: run.points[0][1], z: run.points[0][2]},
                    line: run.points.map(([x, y, z]) => ({x, y: y + 1, z})),
                    lineWidth: run.straight ? Math.max(1, baseWidth / 2) : baseWidth,
                    lineColor: {...color, a: run.straight ? baseOpacity / 2 : baseOpacity},
                    depthTest: false,
                };
            });
        });

        // Draw active trip legs in full colour on top of the stepped-back network
        if (activeTrip && activeTrip.legs) {
            activeTrip.legs.forEach((leg, index) => {
                const pts = leg.shapeSlice;
                if (!pts || pts.length < 2) return;
                const color = hexToRgb(leg.color);
                lines[`trip-leg-${index}`] = {
                    type: "line",
                    label: markerLabel(leg.routeName),
                    position: {x: pts[0][0], y: pts[0][1], z: pts[0][2]},
                    line: pts.map(([x, y, z]) => ({x, y: y + 1.5, z})),
                    lineWidth: Math.max(settings.lineWidth + 1.5, settings.lineWidth * 1.45),
                    lineColor: {...color, a: Math.min(1, Math.max(0.95, settings.lineOpacity))},
                    depthTest: false,
                };
            });
        }

        const routesById = new Map(this.network.routes.map(route => [route.id, route]));
        const stations = {};
        this.network.stations.forEach(station => {
            const heights = stationHeights.get(station.id);
            if (!heights) return; // only stations that a route stops at
            const lineKeys = new Set(station.routes.map(id => routesById.get(id)).filter(route => route && !route.hidden).map(routeKey));
            const dots = [...new Set(station.routes.map(id => routesById.get(id)).filter(route => route && !route.hidden).map(route => route.color))]
                .map(color => `<i style="background:#${color}"></i>`).join("");
            const interchange = lineKeys.size >= 2;
            const onTrip = !tripStationSet || tripStationSet.has(station.id);
            const isKey = tripKeyStations && tripKeyStations.has(station.id);
            const y = heights.reduce((sum, value) => sum + value, 0) / heights.length;
            const cls = [
                "atr-station",
                interchange ? "atr-interchange" : "",
                activeTrip && !onTrip ? "atr-dimmed" : "",
                isKey ? "atr-trip-key" : "",
            ].filter(Boolean).join(" ");
            stations[station.id] = {
                type: "html",
                classes: [],
                label: pickName(station.name, settings.nameMode),
                position: {x: station.x, y: y + 2, z: station.z},
                anchor: {x: 0, y: 0},
                html: `<div class="${cls}" data-id="${station.id}" style="--atr-label:${settings.labelColor}">` +
                    `<span class="atr-dots">${dots}</span><span class="atr-name">${escapeHtml(pickName(station.name, settings.nameMode))}</span></div>`,
                maxDistance: (isKey ? 25000 : interchange ? 3000 : 1200) * settings.labelDistance,
                listed: true,
            };
        });

        this.lineSet.updateMarkersFromData(lines);
        this.stationSet.updateMarkersFromData(stations);
        this.app.mapViewer.redraw();
    }

    drawVehicles(vehicles) {
        const settings = this.settings;
        const now = performance.now();
        const trains = {};
        const seen = new Set();
        const tripRoutes = this.ui && this.ui.activeTrip ? new Set(this.ui.activeTrip.routeIds) : null;
        this.vehicleData.clear();
        vehicles.forEach(vehicle => {
            if (!vehicle.onRoute) return;
            seen.add(vehicle.id);
            this.vehicleData.set(vehicle.id, vehicle);
            const [x, y, z] = vehicle.head;
            const color = settings.trainColor || `#${vehicle.color}`;
            const text = escapeHtml(vehicle.routeNumber || "");
            const following = this.followedTrainId === vehicle.id;
            trains[vehicle.id] = {
                type: "html",
                classes: [],
                label: `${pickName(vehicle.routeName, settings.nameMode)} to ${pickName(vehicle.destination, settings.nameMode)}`,
                position: {x, y: y + 1, z},
                anchor: {x: 0, y: 0},
                html: `<div class="atr-train${vehicle.moving ? "" : " atr-stopped"}${vehicle.suspended ? " atr-suspended" : ""}${following ? " atr-following" : ""}${tripRoutes && !following && !tripRoutes.has(vehicle.routeId) ? " atr-dimmed" : ""}" data-id="${escapeHtml(vehicle.id)}" style="--atr-train:${vehicle.suspended ? "#888" : color};--atr-size:${settings.trainSize}" title="${escapeHtml((vehicle.suspended ? "Held at depot: " : "") + pickName(vehicle.destination, settings.nameMode))}">${text}</div>`,
                listed: false,
            };
            const motion = this.trainMotion.get(vehicle.id);
            const target = new Vector3(x, y + 1, z);
            if (motion) {
                motion.from.copy(motion.current);
                motion.to.copy(target);
                motion.start = now;
            } else {
                this.trainMotion.set(vehicle.id, {from: target.clone(), to: target.clone(), current: target.clone(), start: now});
            }
        });
        [...this.trainMotion.keys()].forEach(id => seen.has(id) || this.trainMotion.delete(id));
        if (this.followedTrainId) {
            const followed = this.vehicleData.get(this.followedTrainId);
            if (followed) {
                this.updateFollowedTrainUi(followed);
            } else {
                this.stopFollowingTrain();
            }
        }
        this.trainSet.updateMarkersFromData(trains);
        // keep the interpolated position, not the jump updateFromData just made
        this.trainSet.markers.forEach((marker, id) => {
            const motion = this.trainMotion.get(id);
            if (motion) marker.position.copy(motion.current);
        });
    }

    updateFollowedTrainUi(vehicle) {
        if (!this.ui || !vehicle) return;
        const mode = this.settings.nameMode;
        const nextStation = vehicle.nextStation ? pickName(vehicle.nextStation, mode) : "";
        this.ui.followedTrain = {
            id: vehicle.id,
            routeName: pickName(vehicle.routeName, mode),
            routeNumber: vehicle.routeNumber || "",
            destination: pickName(vehicle.destination, mode),
            nextStation,
            color: vehicle.suspended ? "#888888" : (this.settings.trainColor || `#${vehicle.color}`),
            moving: !!vehicle.moving,
            suspended: !!vehicle.suspended,
        };
    }

    followTrain(vehicleId) {
        const vehicle = this.vehicleData.get(vehicleId);
        const motion = this.trainMotion.get(vehicleId);
        const cm = this.app.mapViewer && this.app.mapViewer.controlsManager;
        if (!vehicle || !motion || !cm) return;

        if (this.app.viewAnimation) this.app.viewAnimation.cancel();
        if (this.app.mapControls && this.app.mapControls.stopFollowingPlayerMarker) {
            this.app.mapControls.stopFollowingPlayerMarker();
        }

        this.followedTrainId = vehicleId;
        this.updateFollowedTrainUi(vehicle);
        this.drawVehicles([...this.vehicleData.values()]);

        const startX = cm.position.x;
        const startZ = cm.position.z;
        const startDist = cm.distance;
        const targetDist = Math.min(startDist, 180);
        this._followFlying = true;

        this.app.viewAnimation = animate(p => {
            const ep = EasingFunctions.easeInOutQuad(p);
            const cur = this.trainMotion.get(vehicleId);
            const tx = cur ? cur.current.x : motion.current.x;
            const tz = cur ? cur.current.z : motion.current.z;
            cm.position.x = MathUtils.lerp(startX, tx, ep);
            cm.position.z = MathUtils.lerp(startZ, tz, ep);
            if (this.app.appState.controls.state !== "free") {
                cm.distance = MathUtils.lerp(startDist, targetDist, ep);
            }
        }, 380, finished => {
            this._followFlying = false;
            if (finished && this.followedTrainId === vehicleId) {
                this._lastFollowPos = new Vector3(cm.position.x, cm.position.y, cm.position.z);
            }
        });
    }

    stopFollowingTrain() {
        if (!this.followedTrainId && !(this.ui && this.ui.followedTrain)) return;
        this.followedTrainId = null;
        this._followFlying = false;
        this._lastFollowPos = null;
        if (this.ui) this.ui.followedTrain = null;
        if (typeof document !== "undefined") {
            document.querySelectorAll(".atr-train.atr-following").forEach(el => el.classList.remove("atr-following"));
        }
    }

    /**
     * Glides trains between two updates instead of jumping once a second.
     */
    animate(now) {
        requestAnimationFrame(this.animate);
        if (this.trainMotion.size === 0 || !this.trainSet.visible) return;
        this.trainMotion.forEach((motion, id) => {
            const t = Math.min(1, (now - motion.start) / VEHICLES_INTERVAL);
            motion.current.lerpVectors(motion.from, motion.to, t);
            const marker = this.trainSet.markers.get(id);
            if (marker) marker.position.copy(motion.current);
        });
        if (this.followedTrainId && !this._followFlying) {
            const motion = this.trainMotion.get(this.followedTrainId);
            const cm = this.app.mapViewer && this.app.mapViewer.controlsManager;
            if (motion && cm) {
                if (this._lastFollowPos &&
                    (Math.abs(cm.position.x - this._lastFollowPos.x) > 1.5 ||
                     Math.abs(cm.position.z - this._lastFollowPos.z) > 1.5)) {
                    this.stopFollowingTrain();
                } else {
                    cm.position.x = motion.current.x;
                    cm.position.z = motion.current.z;
                    if (!this._lastFollowPos) this._lastFollowPos = new Vector3();
                    this._lastFollowPos.set(cm.position.x, cm.position.y, cm.position.z);
                }
            }
        }
        this.app.mapViewer.redraw();
    }
}

/**
 * When the page is opened with ?from=&to= (station names, case-insensitive), only routes that stop at either
 * name are drawn, so the live layer shows the lines a journey can use. Without the query every route is drawn.
 */
function routeOnPlan(route) {
    const params = new URLSearchParams(window.location.search);
    const from = (params.get("from") || "").trim().toLowerCase();
    const to = (params.get("to") || "").trim().toLowerCase();
    if (!from || !to) return true;
    const names = new Set();
    (route.platforms || []).forEach(platform => names.add(String(platform.name || "").trim().toLowerCase()));
    return names.has(from) || names.has(to);
}

function dimensionOfMap(mapId) {
    const id = (mapId || "").toLowerCase();
    if (id.includes("nether")) return "minecraft/the_nether";
    if (id.includes("end")) return "minecraft/the_end";
    return "minecraft/overworld";
}

function hexToRgb(hex) {
    const value = parseInt(hex, 16) || 0;
    return {r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255};
}

function loadSettings() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch (e) {
        return {};
    }
}

function saveSettings(settings) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (e) {
        // private mode: settings last for this visit only
    }
}
