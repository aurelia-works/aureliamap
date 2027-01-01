<template>
  <div class="atr-top" @keydown.stop @keyup.stop>
    <div v-if="atrUi.available" class="atr-bar" :class="{'atr-bar-open': showDropdown || tripMode}">
      <!-- Single-bar search mode -->
      <div v-if="!tripMode" class="atr-search-row">
        <svg class="atr-search-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2" />
          <line x1="15.5" y1="15.5" x2="20.5" y2="20.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          class="atr-search-input"
          placeholder="Search stations, lines, places…"
          aria-label="Search stations, lines, places"
          autocomplete="off"
          @focus="open = true"
          @input="onQueryInput"
          @keydown.down.prevent="moveActive(1)"
          @keydown.up.prevent="moveActive(-1)"
          @keydown.enter.prevent="pickActive"
          @keydown.escape="closeDropdown"
        />
        <button
          v-if="query"
          type="button"
          class="atr-icon-btn"
          aria-label="Clear search"
          @click="clearQuery"
        >×</button>
        <button
          type="button"
          class="atr-trip-toggle"
          title="Plan a trip"
          aria-label="Plan a trip"
          @click="enterTripMode"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="6" r="2.5" fill="none" stroke="currentColor" stroke-width="2" />
            <circle cx="18" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="2" />
            <path d="M8.5 6h5a3 3 0 0 1 0 6h-3a3 3 0 0 0 0 6h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span>Trip</span>
        </button>
      </div>

      <!-- Trip planner mode -->
      <div v-else class="atr-trip-inputs">
        <div class="atr-trip-fields">
          <div class="atr-trip-field" :class="{'atr-field-picking': atrUi.pickTarget === 'from'}">
            <span class="atr-field-dot atr-dot-from" aria-hidden="true"></span>
            <input
              ref="fromInput"
              v-model="fromQuery"
              type="text"
              class="atr-search-input"
              placeholder="From station (type or click map)…"
              aria-label="From station"
              autocomplete="off"
              @focus="focusField('from')"
              @input="onTripInput('from')"
              @keydown.down.prevent="moveActive(1)"
              @keydown.up.prevent="moveActive(-1)"
              @keydown.enter.prevent="pickActive"
              @keydown.escape="closeTripDropdown"
            />
          </div>
          <div class="atr-trip-field" :class="{'atr-field-picking': atrUi.pickTarget === 'to'}">
            <span class="atr-field-dot atr-dot-to" aria-hidden="true"></span>
            <input
              ref="toInput"
              v-model="toQuery"
              type="text"
              class="atr-search-input"
              placeholder="To station (type or click map)…"
              aria-label="To station"
              autocomplete="off"
              @focus="focusField('to')"
              @input="onTripInput('to')"
              @keydown.down.prevent="moveActive(1)"
              @keydown.up.prevent="moveActive(-1)"
              @keydown.enter.prevent="pickActive"
              @keydown.escape="closeTripDropdown"
            />
          </div>
        </div>
        <div class="atr-trip-controls">
          <button
            type="button"
            class="atr-icon-btn"
            title="Swap from and to"
            aria-label="Swap from and to"
            @click="swapTrip"
          >⇅</button>
          <button
            type="button"
            class="atr-icon-btn"
            title="Close trip planner"
            aria-label="Close trip planner"
            @click="exitTripMode"
          >×</button>
        </div>
      </div>

      <!-- Shared autocomplete results list -->
      <ul v-if="showDropdown" class="atr-results" role="listbox">
        <li
          v-for="(item, idx) in activeResults"
          :key="item.type + ':' + item.id"
          :class="['atr-result', { 'atr-result-active': idx === activeIndex }]"
          role="option"
          :aria-selected="idx === activeIndex"
          @mousedown.prevent="choose(item)"
          @mouseenter="activeIndex = idx"
        >
          <span v-if="item.type === 'station'" class="atr-result-swatch">
            <i v-for="c in item.colors.slice(0, 4)" :key="c" :style="{ background: '#' + c }"></i>
            <i v-if="!item.colors.length" style="background: var(--theme-fg-light)"></i>
          </span>
          <span v-else-if="item.type === 'line'" class="atr-result-line" :style="{ background: '#' + item.colors[0] }"></span>
          <span v-else class="atr-result-pin" aria-hidden="true">◎</span>

          <span class="atr-result-text">
            <span class="atr-result-name">
              {{ item.name }}
              <span v-if="item.closed" class="atr-tag-closed">Closed</span>
            </span>
            <span v-if="item.subtitle" class="atr-result-sub">{{ item.subtitle }}</span>
          </span>

          <span v-if="!tripMode" class="atr-result-kind">{{ kindLabel(item.type) }}</span>
        </li>
      </ul>
      <div v-else-if="showEmptySearch" class="atr-results-empty">
        {{ tripMode ? 'No matching stations.' : 'No matching stations, lines or places.' }}
      </div>

      <!-- Trip itinerary -->
      <div v-if="tripMode && atrUi.tripResult && !showDropdown" class="atr-trip-body">
        <template v-if="atrUi.tripResult.found && !atrUi.tripResult.sameStation">
          <div class="atr-trip-summary" :class="{'atr-no-time': !atrUi.tripResult.aboutText}">
            <span v-if="atrUi.tripResult.aboutText" class="atr-trip-time">{{ atrUi.tripResult.aboutText }}</span>
            <span class="atr-trip-meta">
              {{ atrUi.tripResult.totalStops }} {{ atrUi.tripResult.totalStops === 1 ? 'stop' : 'stops' }}
              · {{ changesText(atrUi.tripResult.changes) }}
            </span>
          </div>
          <div v-if="atrUi.nextDeparture" class="atr-trip-next">
            Next train {{ atrUi.nextDeparture.countdown === 'Due' ? 'due' : 'in ' + atrUi.nextDeparture.countdown }}
            <span v-if="atrUi.nextDeparture.platform"> · Platform {{ atrUi.nextDeparture.platform }}</span>
            <span v-if="atrUi.nextDeparture.scheduled"> (scheduled)</span>
          </div>
          <ol class="atr-trip-legs">
            <template v-for="(leg, i) in atrUi.tripResult.legs" :key="leg.routeId + '-' + i">
              <li v-if="i > 0" class="atr-trip-change-row">
                <span class="atr-change-dot" aria-hidden="true"></span>
                <span>Change at <strong>{{ leg.fromName }}</strong></span>
              </li>
              <li
                class="atr-trip-leg"
                :style="{'--atr-route': '#' + leg.color}"
              >
                <div class="atr-leg-head">
                  <span class="atr-leg-line">{{ [leg.routeNumber, leg.routeName].filter(Boolean).join(' ') }}</span>
                  <span class="atr-leg-stops">{{ leg.stopCount }} {{ leg.stopCount === 1 ? 'stop' : 'stops' }}</span>
                </div>
                <div class="atr-leg-endpoints">{{ leg.fromName }} → {{ leg.toName }}</div>
              </li>
            </template>
          </ol>
        </template>

        <div v-else-if="atrUi.tripResult.found && atrUi.tripResult.sameStation" class="atr-trip-note">
          Already at {{ atrUi.tripResult.fromName }}.
        </div>

        <div v-else class="atr-trip-note">
          <div>{{ noTripMessage(atrUi.tripResult) }}</div>
          <div v-if="atrUi.tripResult.nearestReachable" class="atr-trip-nearest">
            Nearest reachable stop:
            <button
              type="button"
              class="atr-link-btn"
              @click="routeToNearest(atrUi.tripResult.nearestReachable.id)"
            >{{ atrUi.tripResult.nearestReachable.name }}</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="atrUi.serverOffline" class="atr-offline-note" role="status">
      Train server unreachable — map still works
    </div>

    <div
      v-if="atrUi.followedTrain"
      class="atr-follow-chip"
      :style="{'--atr-route': atrUi.followedTrain.color}"
      role="status"
    >
      <div class="atr-follow-info">
        <div class="atr-follow-title">
          {{ [atrUi.followedTrain.routeNumber, atrUi.followedTrain.routeName].filter(Boolean).join(' ') }}
          → {{ atrUi.followedTrain.destination }}
        </div>
        <div class="atr-follow-sub">
          <span v-if="atrUi.followedTrain.nextStation">Next: {{ atrUi.followedTrain.nextStation }} · </span>
          {{ atrUi.followedTrain.suspended ? 'Held at depot' : (atrUi.followedTrain.moving ? 'Following live train' : 'Stopped at platform') }}
        </div>
      </div>
      <button
        type="button"
        class="atr-icon-btn"
        title="Stop following"
        aria-label="Stop following train"
        @click="stopFollowing"
      >×</button>
    </div>
  </div>
</template>

<script>
export default {
  name: "AtrTopBar",
  data() {
    return {
      query: "",
      fromQuery: "",
      toQuery: "",
      tripMode: false,
      activeField: null, // 'from' | 'to' | null
      open: false,
      activeIndex: 0,
      atrUi: this.$bluemap.appState.atrUi,
    };
  },
  computed: {
    activeResults() {
      void this.atrUi.networkVersion;
      if (!this.tripMode) {
        if (!this.query.trim()) return [];
        return this.$bluemap.atrLayer.search(this.query, 8);
      }
      const q = this.activeField === "from" ? this.fromQuery : this.activeField === "to" ? this.toQuery : "";
      if (!q.trim()) return [];
      return this.$bluemap.atrLayer.search(q, 12).filter(r => r.type === "station").slice(0, 7);
    },
    showDropdown() {
      return this.open && this.activeResults.length > 0;
    },
    showEmptySearch() {
      if (!this.open || this.activeResults.length > 0) return false;
      const q = !this.tripMode ? this.query : (this.activeField === "from" ? this.fromQuery : this.activeField === "to" ? this.toQuery : "");
      return q.trim().length >= 2;
    },
  },
  watch: {
    "atrUi.fromId"(id) {
      if (id) {
        this.tripMode = true;
        this.fromQuery = this.$bluemap.atrLayer.stationLabel(id);
        if (!this.atrUi.toId) {
          this.atrUi.pickTarget = "to";
          this.$nextTick(() => this.$refs.toInput && this.$refs.toInput.focus());
        }
      } else if (!this.atrUi.toId) {
        this.fromQuery = "";
      }
    },
    "atrUi.toId"(id) {
      if (id) {
        this.tripMode = true;
        this.toQuery = this.$bluemap.atrLayer.stationLabel(id);
        if (!this.atrUi.fromId) {
          this.atrUi.pickTarget = "from";
          this.$nextTick(() => this.$refs.fromInput && this.$refs.fromInput.focus());
        }
      } else if (!this.atrUi.fromId) {
        this.toQuery = "";
      }
    },
    "atrUi.networkVersion"() {
      if (this.atrUi.fromId) this.fromQuery = this.$bluemap.atrLayer.stationLabel(this.atrUi.fromId);
      if (this.atrUi.toId) this.toQuery = this.$bluemap.atrLayer.stationLabel(this.atrUi.toId);
      if (this.atrUi.fromId || this.atrUi.toId) this.tripMode = true;
    },
  },
  mounted() {
    if (this.atrUi.fromId || this.atrUi.toId) {
      this.tripMode = true;
      if (this.atrUi.fromId) this.fromQuery = this.$bluemap.atrLayer.stationLabel(this.atrUi.fromId);
      if (this.atrUi.toId) this.toQuery = this.$bluemap.atrLayer.stationLabel(this.atrUi.toId);
    }
    this._onDocClick = (e) => {
      if (!this.$el.contains(e.target)) {
        this.open = false;
      }
    };
    document.addEventListener("click", this._onDocClick);
  },
  beforeUnmount() {
    document.removeEventListener("click", this._onDocClick);
  },
  methods: {
    onQueryInput() {
      this.open = true;
      this.activeIndex = 0;
    },
    enterTripMode() {
      this.tripMode = true;
      this.open = false;
      this.activeField = "from";
      this.atrUi.pickTarget = "from";
      this.$nextTick(() => this.$refs.fromInput && this.$refs.fromInput.focus());
    },
    exitTripMode() {
      this.tripMode = false;
      this.open = false;
      this.activeField = null;
      this.fromQuery = "";
      this.toQuery = "";
      this.$bluemap.atrLayer.clearTrip();
    },
    focusField(field) {
      this.activeField = field;
      this.atrUi.pickTarget = field;
      this.open = true;
      this.activeIndex = 0;
    },
    onTripInput(field) {
      this.activeField = field;
      this.atrUi.pickTarget = field;
      this.open = true;
      this.activeIndex = 0;
    },
    moveActive(delta) {
      if (!this.activeResults.length) return;
      this.open = true;
      this.activeIndex = (this.activeIndex + delta + this.activeResults.length) % this.activeResults.length;
    },
    pickActive() {
      if (!this.activeResults.length) return;
      const item = this.activeResults[this.activeIndex] || this.activeResults[0];
      this.choose(item);
    },
    choose(item) {
      if (!this.tripMode) {
        this.query = item.name;
        this.open = false;
        this.$bluemap.atrLayer.selectSearchResult(item);
        if (this.$refs.searchInput) this.$refs.searchInput.blur();
        return;
      }
      this.open = false;
      if (this.activeField === "from") {
        this.fromQuery = item.name;
        this.$bluemap.atrLayer.setTripFrom(item.id);
        if (!this.atrUi.toId) {
          this.activeField = "to";
          this.atrUi.pickTarget = "to";
          this.$nextTick(() => this.$refs.toInput && this.$refs.toInput.focus());
        } else {
          this.atrUi.pickTarget = null;
          if (this.$refs.fromInput) this.$refs.fromInput.blur();
        }
      } else {
        this.toQuery = item.name;
        this.$bluemap.atrLayer.setTripTo(item.id);
        this.atrUi.pickTarget = null;
        if (this.$refs.toInput) this.$refs.toInput.blur();
      }
    },
    swapTrip() {
      this.open = false;
      const tmp = this.fromQuery;
      this.fromQuery = this.toQuery;
      this.toQuery = tmp;
      this.$bluemap.atrLayer.swapTrip();
    },
    routeToNearest(stationId) {
      this.toQuery = this.$bluemap.atrLayer.stationLabel(stationId);
      this.$bluemap.atrLayer.setTripTo(stationId);
    },
    clearQuery() {
      this.query = "";
      this.open = false;
      this.activeIndex = 0;
    },
    closeDropdown() {
      this.open = false;
      if (this.$refs.searchInput) this.$refs.searchInput.blur();
    },
    closeTripDropdown() {
      this.open = false;
      this.atrUi.pickTarget = null;
    },
    kindLabel(type) {
      return type === "station" ? "Station" : type === "line" ? "Line" : "Place";
    },
    changesText(changes) {
      if (changes === 0) return "Direct";
      return changes === 1 ? "1 change" : `${changes} changes`;
    },
    noTripMessage(result) {
      if (result.reason === "from-closed") return `${result.fromName} is closed.`;
      if (result.reason === "to-closed") return `No trip — ${result.toName} is closed.`;
      return `No trip from ${result.fromName} to ${result.toName}.`;
    },
    stopFollowing() {
      this.$bluemap.atrLayer.stopFollowingTrain();
    },
  },
};
</script>
