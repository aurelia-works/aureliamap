<template>
  <div class="atr-top" @keydown.stop @keyup.stop>
    <div class="atr-bar" :class="{'atr-bar-open': showResults}">
      <div class="atr-search-row">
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
      </div>

      <ul v-if="showResults" class="atr-results" role="listbox">
        <li
          v-for="(item, idx) in results"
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

          <span class="atr-result-kind">{{ kindLabel(item.type) }}</span>
        </li>
      </ul>
      <div v-else-if="open && query.trim().length >= 2 && results.length === 0" class="atr-results-empty">
        No matching stations, lines or places.
      </div>
    </div>

    <div v-if="atrUi.serverOffline" class="atr-offline-note" role="status">
      Train server unreachable — map still works
    </div>
  </div>
</template>

<script>
export default {
  name: "AtrTopBar",
  data() {
    return {
      query: "",
      open: false,
      activeIndex: 0,
      atrUi: this.$bluemap.appState.atrUi,
    };
  },
  computed: {
    results() {
      // depend on networkVersion so results refresh when network loads
      void this.atrUi.networkVersion;
      if (!this.query.trim()) return [];
      return this.$bluemap.atrLayer.search(this.query, 8);
    },
    showResults() {
      return this.open && this.results.length > 0;
    },
  },
  mounted() {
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
    moveActive(delta) {
      if (!this.results.length) return;
      this.open = true;
      this.activeIndex = (this.activeIndex + delta + this.results.length) % this.results.length;
    },
    pickActive() {
      if (!this.results.length) return;
      const item = this.results[this.activeIndex] || this.results[0];
      this.choose(item);
    },
    choose(item) {
      this.query = item.name;
      this.open = false;
      this.$bluemap.atrLayer.selectSearchResult(item);
      if (this.$refs.searchInput) this.$refs.searchInput.blur();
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
    kindLabel(type) {
      return type === "station" ? "Station" : type === "line" ? "Line" : "Place";
    },
  },
};
</script>
