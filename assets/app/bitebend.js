// Bite Bend on the web: the same carts, menus, hours and events as the
// iPhone app, read from the same database with the public (read-only) key.
// Location, if someone shares it, stays in their browser: it's only used to
// sort carts by distance and is never sent anywhere.
(function () {
  "use strict";

  // ---- Settings ----------------------------------------------------------
  // The publishable key is meant to be public: it can only read published
  // listings. (Never put the secret key here.)
  const SUPABASE_URL = "https://vuffiqzccmvqgpjhxjpm.supabase.co";
  const SUPABASE_KEY = "sb_publishable_2Bjmwimj6pnhwyBfhLMOhQ_LAwRi0g0";
  const BEND = [44.0582, -121.3153];
  const BEND_TZ = "America/Los_Angeles";
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  // Emoji stand-ins for the app's icons.
  const SYMBOL_EMOJI = {
    "takeoutbag.and.cup.and.straw.fill": "🥡",
    "fork.knife": "🍴",
    "flame.fill": "🔥",
    "leaf.fill": "🌿",
    "fish.fill": "🐟",
    "circle.grid.cross.fill": "🍕",
    "cup.and.saucer.fill": "☕",
    "sun.max.fill": "☀️",
    "snowflake": "❄️",
    "carrot.fill": "🥕",
    "square.grid.2x2.fill": "🧇",
    "birthday.cake.fill": "🎂",
    "water.waves": "🌊",
    "circle.grid.2x2.fill": "🍡",
  };

  // Dishes that are also looked for on menus (same words as the app).
  const DISH_PATTERNS = {
    "fries": /\bfries\b|\b(small|large|side of) fry\b/i,
    "burgers": /burgers?\b/i,
    "tacos": /\btacos?\b/i,
    "wings": /\bwings?\b/i,
    "pizza": /\bpizzas?\b/i,
    "hot dogs": /\bhot ?dogs?\b/i,
    "sandwiches": /\bsandwich(es)?\b|\bsandos?\b/i,
    "salads": /\bsalads?\b/i,
  };
  const NAME_ONLY_DISHES = new Set(["salads"]);

  // Which page this is: "list" (/carts/), "cart" (/carts/<id>/) or "pod" (/pods/<pod>/).
  const PAGE = document.querySelector("main").dataset.page || "list";
  const PAGE_CART_ID = document.querySelector("main").dataset.cartId || "";

  /** Each cart has its own page, e.g. /carts/basecamp-luckeys-woodsman/. */
  const cartURL = (cart) => `/carts/${encodeURIComponent(cart.id)}/`;
  /** Same as tools/build-pages.py, e.g. "River's Place" → "rivers-place". */
  const podSlug = (name) => name.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  // ---- State -------------------------------------------------------------
  const state = {
    carts: [],
    events: [],
    loaded: false,
    openNowOnly: false,
    cuisine: null,
    here: null, // [lat, lng] once the person shares their location
  };

  // ---- Small helpers -----------------------------------------------------

  /** Builds an element. Text is always added as text, never as HTML. */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "style") Object.assign(node.style, value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : String(child));
    }
    return node;
  }

  const $ = (id) => document.getElementById(id);

  /** Only allow ordinary web links (no javascript: or other tricks). */
  function safeURL(value) {
    if (!value) return null;
    try {
      const url = new URL(value);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
      return null;
    }
  }

  function safeColor(value) {
    return /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#154733";
  }

  function emojiFor(cart) {
    return SYMBOL_EMOJI[cart.placeholder_symbol] || "🍴";
  }

  // ---- Bend time ---------------------------------------------------------

  /** The current day and time in Bend, whatever time zone the visitor is in. */
  function bendNow(date = new Date()) {
    const parts = {};
    new Intl.DateTimeFormat("en-US", {
      timeZone: BEND_TZ, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
    }).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday) + 1;
    return {
      weekday, // 1 = Sunday … 7 = Saturday, like the app
      minute: Number(parts.hour) * 60 + Number(parts.minute),
      dateKey: `${parts.year}-${parts.month}-${parts.day}`,
      stamp: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`,
    };
  }

  function minutesOf(time) {
    const [h, m] = String(time || "0:0").split(":").map(Number);
    return h * 60 + (m || 0);
  }

  function periodsOf(cart) {
    return (cart.opening_hours || []).map((h) => ({
      weekday: h.weekday, opensAt: minutesOf(h.opens_at), closesAt: minutesOf(h.closes_at),
    }));
  }

  /** true, false, or null when the hours aren't listed. */
  function isOpen(cart, now = bendNow()) {
    const periods = periodsOf(cart);
    if (periods.length === 0) return null;
    const yesterday = now.weekday === 1 ? 7 : now.weekday - 1;
    return periods.some((p) => {
      if (p.closesAt <= p.opensAt) { // runs past midnight
        return (p.weekday === now.weekday && now.minute >= p.opensAt)
          || (p.weekday === yesterday && now.minute < p.closesAt);
      }
      return p.weekday === now.weekday && now.minute >= p.opensAt && now.minute < p.closesAt;
    });
  }

  function timeText(minutes) {
    const h = Math.floor(minutes / 60) % 24;
    const m = minutes % 60;
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${hour12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }

  function hoursText(cart, weekday) {
    const todays = periodsOf(cart).filter((p) => p.weekday === weekday).sort((a, b) => a.opensAt - b.opensAt);
    if (todays.length === 0) return "Closed";
    return todays.map((p) => `${timeText(p.opensAt)} – ${timeText(p.closesAt)}`).join(", ");
  }

  // ---- Distance ----------------------------------------------------------

  function metersBetween(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad;
    const dLng = (b[1] - a[1]) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  function distanceTo(cart) {
    return state.here ? metersBetween(state.here, [cart.latitude, cart.longitude]) : null;
  }

  const USES_MILES = (() => {
    try {
      const region = new Intl.Locale(navigator.language || "en-US").maximize().region;
      return ["US", "GB", "LR", "MM"].includes(region);
    } catch {
      return true;
    }
  })();

  /** "110 ft", "0.4 mi", "12.1 mi" (or "650 m", "1.2 km"), like the app. */
  function distanceText(meters) {
    const number = (value, digits) => new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value);
    if (USES_MILES) {
      return meters < 160 ? `${number(Math.round(meters * 3.28084 / 10) * 10, 0)} ft` : `${number(meters / 1609.344, 1)} mi`;
    }
    return meters < 1000 ? `${number(Math.round(meters / 10) * 10, 0)} m` : `${number(meters / 1000, 1)} km`;
  }

  // ---- Filters -----------------------------------------------------------

  function cuisineParts(label) {
    return String(label || "").split(/[,&/]/).map((s) => s.trim()).filter(Boolean);
  }

  function cuisineOptions() {
    const seen = new Set();
    const unique = [];
    for (const part of state.carts.flatMap((c) => cuisineParts(c.cuisine))) {
      const key = part.toLowerCase();
      if (!seen.has(key)) { seen.add(key); unique.push(part); }
    }
    return unique.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  }

  function matchesCuisine(cart, choice) {
    if (String(cart.cuisine || "").toLowerCase().includes(choice.toLowerCase())) return true;
    const pattern = DISH_PATTERNS[choice.toLowerCase()];
    if (!pattern) return false;
    return (cart.menu_items || []).some((item) => {
      const text = NAME_ONLY_DISHES.has(choice.toLowerCase()) ? item.name : `${item.name} ${item.details || ""}`;
      return pattern.test(text || "");
    });
  }

  function visibleCarts() {
    const now = bendNow();
    return state.carts.filter((cart) =>
      (!state.openNowOnly || isOpen(cart, now) === true)
      && (!state.cuisine || matchesCuisine(cart, state.cuisine)));
  }

  function byName(a, b) {
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  }

  /** One group per pod; with location, nearest first, otherwise A–Z. */
  function groupedByPod(carts) {
    const nearest = state.here != null;
    const sorted = nearest
      ? [...carts].sort((a, b) => distanceTo(a) - distanceTo(b))
      : [...carts].sort(byName);
    const byPod = new Map();
    const notAtPod = [];
    for (const cart of sorted) {
      if (!cart.pod_name) { notAtPod.push(cart); continue; }
      if (!byPod.has(cart.pod_name)) byPod.set(cart.pod_name, []);
      byPod.get(cart.pod_name).push(cart);
    }
    let groups = [...byPod.entries()].map(([pod, list]) => ({ title: pod, pod, carts: list }));
    if (!nearest) groups.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
    if (notAtPod.length) groups.push({ title: "Other Carts & Trucks", carts: notAtPod });
    return groups;
  }

  // ---- Loading -----------------------------------------------------------

  async function fetchJSON(path) {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: SUPABASE_KEY, Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function load() {
    showStatus("Loading carts…");
    try {
      const [carts, events] = await Promise.all([
        fetchJSON("carts?select=*,menu_items(*),opening_hours(*)&is_published=eq.true"),
        fetchJSON("events?select=*&is_published=eq.true&order=starts_at.asc"),
      ]);
      carts.forEach((c) => (c.menu_items || []).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)));
      state.carts = carts.sort(byName);
      state.events = events;
      state.loaded = true;
      showStatus("");
      render();
    } catch (error) {
      showStatus("Couldn't load the carts. Check your internet connection and try again.", true);
    }
  }

  function showStatus(text, withRetry) {
    const box = $("status");
    if (PAGE !== "list") return; // cart and pod pages already show their details
    box.replaceChildren();
    if (!text) { box.hidden = true; return; }
    box.hidden = false;
    box.append(el("p", {}, text));
    if (withRetry) box.append(el("button", { type: "button", class: "button", onclick: load }, "Try Again"));
  }

  // ---- Location ----------------------------------------------------------

  function askForLocation() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (position) => {
        state.here = [position.coords.latitude, position.coords.longitude];
        render();
        if (map && currentRoute().name === "map") map.setView(state.here, 15);
      },
      () => {
        const button = $("nearme");
        if (button) button.textContent = "Location is off, so carts are sorted A–Z";
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }

  // ---- Routing -----------------------------------------------------------

  function currentRoute() {
    const hash = decodeURIComponent(location.hash.replace(/^#/, ""));
    if (hash.startsWith("cart/")) return { name: "cart", id: hash.slice(5) };
    if (hash === "list" || hash === "events" || hash === "map") return { name: hash };
    if (PAGE === "cart") return { name: "cart", id: PAGE_CART_ID };
    if (PAGE === "pod") return { name: "pod" };
    return { name: "map" };
  }

  let lastRouteName = null;

  function render() {
    const route = currentRoute();
    for (const name of ["map", "list", "events", "cart", "pod"]) $(`view-${name}`).hidden = name !== route.name;
    $("filters").hidden = !(route.name === "map" || route.name === "list");
    document.body.dataset.view = route.name;
    document.querySelectorAll(".tabbar a").forEach((a) => {
      const active = a.dataset.tab === route.name;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    renderFilterPill();
    if (!state.loaded) return;
    if (route.name === "map") renderMap();
    if (route.name === "list") renderList();
    if (route.name === "events") renderEvents();
    if (route.name === "cart") renderCart(route.id);
    if (route.name !== lastRouteName || route.name === "cart") window.scrollTo(0, 0);
    lastRouteName = route.name;
  }

  // ---- Filter pill -------------------------------------------------------

  function renderFilterPill() {
    const hangry = $("hangry");
    hangry.textContent = state.cuisine ? `HANGRY! · ${state.cuisine}` : "HANGRY!";
    hangry.classList.toggle("on", !!state.cuisine);
    const open = $("opennow");
    open.classList.toggle("on", state.openNowOnly);
    open.setAttribute("aria-pressed", String(state.openNowOnly));
  }

  function openPicker() {
    const list = $("picker-list");
    const choose = (value) => () => { state.cuisine = value; closePicker(); render(); };
    list.replaceChildren(
      el("button", { type: "button", class: `choice${state.cuisine ? "" : " chosen"}`, onclick: choose(null) }, "All Food"),
      ...cuisineOptions().map((option) =>
        el("button", { type: "button", class: `choice${state.cuisine === option ? " chosen" : ""}`, onclick: choose(option) }, option)),
    );
    const picker = $("picker");
    picker.hidden = false;
    picker.classList.remove("boom");
    void picker.offsetWidth; // restart the burst animation
    picker.classList.add("boom");
    (list.querySelector(".chosen") || list.firstChild).focus();
  }

  function closePicker() {
    $("picker").hidden = true;
    $("hangry").focus();
  }

  function emptyMessage() {
    const reasons = [];
    if (state.openNowOnly) reasons.push("open right now");
    const what = state.cuisine ? `${state.cuisine} carts` : "carts";
    return el("div", { class: "empty" },
      el("p", { class: "empty-title" }, `No ${what}${reasons.length ? " " + reasons.join(" ") : ""}`),
      el("p", {}, "Try a different food, or check back later."),
      el("button", { type: "button", class: "button", onclick: () => { state.openNowOnly = false; state.cuisine = null; render(); } }, "Show All Carts"));
  }

  // ---- List --------------------------------------------------------------

  function placeholderTile(cart, size) {
    return el("div", { class: `tile ${size || ""}`, style: { background: safeColor(cart.placeholder_color) }, "aria-hidden": "true" }, emojiFor(cart));
  }

  function openBadge(cart) {
    const open = isOpen(cart);
    if (open === true) return el("span", { class: "badge open" }, "Open");
    if (open === false) return el("span", { class: "badge closed" }, "Closed");
    return el("span", { class: "badge unknown" }, "Hours not listed");
  }

  function cartRow(cart) {
    const meters = distanceTo(cart);
    return el("a", { class: "row", href: cartURL(cart) },
      placeholderTile(cart),
      el("div", { class: "row-text" },
        el("div", { class: "row-name" }, cart.name),
        el("div", { class: "row-cuisine" }, cart.cuisine || ""),
        el("div", { class: "row-meta" }, openBadge(cart), meters != null ? el("span", { class: "distance" }, distanceText(meters)) : null)),
      el("span", { class: "chevron", "aria-hidden": "true" }, "›"));
  }

  function renderList() {
    const carts = visibleCarts();
    const list = $("list");
    const nearme = $("nearme");
    nearme.hidden = state.here != null || !navigator.geolocation;
    if (carts.length === 0) { list.replaceChildren(emptyMessage()); return; }
    list.replaceChildren(...groupedByPod(carts).map((group) =>
      el("section", { class: "group" },
        el("h2", { class: "group-title" }, group.pod ? el("a", { href: `/pods/${podSlug(group.pod)}/` }, group.title) : group.title),
        el("div", { class: "rows" }, group.carts.map(cartRow)))));
  }

  // ---- Map ---------------------------------------------------------------

  let map = null;
  let markerLayer = null;
  let hereMarker = null;

  function tileLayer() {
    return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
  }

  function renderMap() {
    if (!window.L) return;
    if (!map) {
      map = L.map("map", { zoomControl: true }).setView(BEND, 13);
      tileLayer().addTo(map);
      markerLayer = L.layerGroup().addTo(map);
      if (navigator.geolocation) {
        const Locate = L.Control.extend({
          options: { position: "topleft" },
          onAdd() {
            const button = el("button", { type: "button", class: "locate", title: "Show where I am", "aria-label": "Show where I am" }, "📍");
            L.DomEvent.disableClickPropagation(button);
            button.addEventListener("click", askForLocation);
            return button;
          },
        });
        map.addControl(new Locate());
      }
    }
    setTimeout(() => map.invalidateSize(), 0);

    markerLayer.clearLayers();
    const carts = visibleCarts();
    for (const cart of carts) {
      const marker = L.circleMarker([cart.latitude, cart.longitude], {
        radius: 10, weight: 2, color: "#ffffff", fillColor: safeColor(cart.placeholder_color), fillOpacity: 1,
      });
      marker.bindTooltip(cart.name);
      marker.bindPopup(() => el("a", { class: "popup", href: cartURL(cart) },
        placeholderTile(cart, "small"),
        el("span", {}, el("strong", {}, cart.name), el("br"), cart.cuisine || "", el("br"), openBadge(cart))));
      markerLayer.addLayer(marker);
    }

    if (state.here) {
      if (!hereMarker) {
        hereMarker = L.circleMarker(state.here, { radius: 8, weight: 3, color: "#ffffff", fillColor: "#3E8FD9", fillOpacity: 1 })
          .bindTooltip("You are here").addTo(map);
      } else {
        hereMarker.setLatLng(state.here);
      }
    }

    const notice = $("map-notice");
    notice.hidden = carts.length > 0;
    notice.replaceChildren(...(carts.length ? [] : [emptyMessage()]));
  }

  // ---- Cart page ---------------------------------------------------------

  function priceText(price) {
    if (price == null) return "";
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(price);
  }

  function lastUpdatedText(iso) {
    const then = new Date(iso);
    if (isNaN(then)) return "";
    const days = Math.round((Date.now() - then.getTime()) / 86400000);
    const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    if (days < 1) return "Last updated today";
    if (days < 30) return `Last updated ${rtf.format(-days, "day")}`;
    if (days < 365) return `Last updated ${rtf.format(-Math.round(days / 30), "month")}`;
    return `Last updated ${rtf.format(-Math.round(days / 365), "year")}`;
  }

  function section(title, ...content) {
    return el("section", { class: "card-section" }, el("h2", {}, title), ...content);
  }

  function instagramHandle(url) {
    const match = /instagram\.com\/([A-Za-z0-9._]+)/i.exec(url || "");
    return match ? `@${match[1]}` : "Instagram";
  }

  let cartMap = null;

  function renderCart(id) {
    const cart = state.carts.find((c) => c.id === id);
    const box = $("cart");
    if (cartMap) { cartMap.remove(); cartMap = null; }
    if (!cart) {
      box.replaceChildren(el("div", { class: "empty" },
        el("p", { class: "empty-title" }, "We couldn't find that cart"),
        el("a", { class: "button", href: "/carts/#list" }, "See All Carts")));
      return;
    }
    if (PAGE === "list") document.title = `${cart.name} · Bite Bend`;

    const photo = safeURL(cart.photo_url);
    const header = el("header", { class: "cart-header" },
      photo && photo.startsWith(SUPABASE_URL)
        ? el("img", { class: "cart-photo", src: photo, alt: `${cart.name}` })
        : el("div", { class: "cart-placeholder", style: { background: safeColor(cart.placeholder_color) }, "aria-hidden": "true" }, emojiFor(cart)),
      el("h1", {}, cart.name),
      el("p", { class: "cuisine" }, cart.cuisine || ""),
      el("p", {}, openBadge(cart), cart.pod_name
        ? el("span", { class: "pod" }, " at ", el("a", { href: `/pods/${podSlug(cart.pod_name)}/` }, cart.pod_name)) : null),
      cart.summary ? el("p", { class: "summary" }, cart.summary) : null);

    const parts = [el("a", { class: "back", href: "/carts/#list" }, "‹ All carts"), header];

    if (cart.notice && cart.notice_until && new Date(cart.notice_until) > new Date()) {
      parts.push(el("aside", { class: "notice" }, el("strong", {}, "From the owner"), el("p", {}, cart.notice)));
    }

    const menu = cart.menu_items || [];
    if (menu.length) {
      parts.push(section("Menu", el("ul", { class: "menu" }, menu.map((item) =>
        el("li", {},
          el("div", { class: "menu-line" }, el("span", { class: "menu-name" }, item.name), el("span", { class: "menu-price" }, priceText(item.price))),
          item.details ? el("div", { class: "menu-details" }, item.details) : null)))));
    }

    const today = bendNow().weekday;
    if (periodsOf(cart).length) {
      parts.push(section("Hours",
        el("table", { class: "hours" }, el("tbody", {}, [1, 2, 3, 4, 5, 6, 7].map((day) =>
          el("tr", { class: day === today ? "today" : null },
            el("th", { scope: "row" }, DAY_NAMES[day - 1]),
            el("td", {}, hoursText(cart, day)))))),
        el("p", { class: "small" }, "Times shown in Bend, Oregon time.")));
    } else {
      parts.push(section("Hours", el("p", {}, "Hours not listed.")));
    }

    const lat = Number(cart.latitude), lng = Number(cart.longitude);
    const mapBox = el("div", { class: "cart-map", role: "img", "aria-label": `Map showing ${cart.name}` });
    parts.push(section("Location",
      mapBox,
      cart.address ? el("p", {}, cart.address) : null,
      el("div", { class: "buttons" },
        el("a", { class: "button", href: `https://maps.apple.com/?daddr=${lat},${lng}`, target: "_blank", rel: "noopener" }, "Directions (Apple Maps)"),
        el("a", { class: "button secondary", href: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, target: "_blank", rel: "noopener" }, "Directions (Google Maps)"))));

    const contact = [];
    const order = safeURL(cart.order_url);
    const website = safeURL(cart.website_url);
    const instagram = safeURL(cart.instagram_url);
    if (order) contact.push(el("a", { href: order, target: "_blank", rel: "noopener" }, "🛍️ Order online"));
    if (cart.phone) contact.push(el("a", { href: `tel:${String(cart.phone).replace(/[^0-9+]/g, "")}` }, `📞 ${cart.phone}`));
    if (cart.email && /^[^\s@<>"]+@[^\s@<>"]+$/.test(cart.email)) contact.push(el("a", { href: `mailto:${cart.email}` }, `✉️ ${cart.email}`));
    if (website) {
      const isInstagram = /instagram\.com/i.test(website);
      contact.push(el("a", { href: website, target: "_blank", rel: "noopener" },
        isInstagram ? `📸 ${instagramHandle(website)}` : `🌐 ${new URL(website).hostname.replace(/^www\./, "")}`));
    }
    if (instagram && instagram !== website) contact.push(el("a", { href: instagram, target: "_blank", rel: "noopener" }, `📸 ${instagramHandle(instagram)}`));
    if (contact.length) parts.push(section("Contact", el("ul", { class: "contact" }, contact.map((a) => el("li", {}, a)))));

    if (cart.updated_at) parts.push(el("p", { class: "small updated" }, lastUpdatedText(cart.updated_at)));
    parts.push(el("p", { class: "small" }, "Reviews and favorites are in the ", el("a", { href: "/" }, "Bite Bend iPhone app"), "."));

    box.replaceChildren(...parts);

    if (window.L && !isNaN(lat) && !isNaN(lng)) {
      cartMap = L.map(mapBox, { zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false })
        .setView([lat, lng], 16);
      tileLayer().addTo(cartMap);
      L.circleMarker([lat, lng], { radius: 10, weight: 2, color: "#ffffff", fillColor: safeColor(cart.placeholder_color), fillOpacity: 1 }).addTo(cartMap);
    }
  }

  // ---- Events ------------------------------------------------------------

  function eventDayTitle(dateKey, now) {
    if (dateKey === now.dateKey) return "Today";
    const [y, m, d] = dateKey.split("-").map(Number);
    const day = new Date(Date.UTC(y, m - 1, d, 12));
    const [ty, tm, td] = now.dateKey.split("-").map(Number);
    const tomorrow = new Date(Date.UTC(ty, tm - 1, td + 1, 12));
    if (day.toISOString().slice(0, 10) === tomorrow.toISOString().slice(0, 10)) return "Tomorrow";
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(day);
  }

  function clockOf(stamp) {
    const [h, m] = stamp.slice(11, 16).split(":").map(Number);
    return timeText(h * 60 + m);
  }

  function renderEvents() {
    const now = bendNow();
    // Event times are Bend times without a zone, so compare them as text.
    const upcoming = state.events.filter((e) => String(e.ends_at) > now.stamp);
    const box = $("events");
    if (upcoming.length === 0) {
      box.replaceChildren(el("div", { class: "empty" }, el("p", { class: "empty-title" }, "No upcoming events"), el("p", {}, "Check back soon.")));
      return;
    }
    const days = new Map();
    for (const event of upcoming) {
      const key = String(event.starts_at).slice(0, 10);
      if (!days.has(key)) days.set(key, []);
      days.get(key).push(event);
    }
    box.replaceChildren(...[...days.entries()].map(([key, list]) =>
      el("section", { class: "group" },
        el("h2", { class: "day-title" }, eventDayTitle(key, now)),
        el("div", { class: "rows" }, list.map((event) => {
          const carts = (event.cart_ids || []).map((id) => state.carts.find((c) => c.id === id)).filter(Boolean);
          return el("article", { class: "event" },
            el("h3", {}, event.title),
            el("p", { class: "event-time" }, `${clockOf(event.starts_at)} – ${clockOf(event.ends_at)}`),
            event.location_name ? el("p", { class: "event-place" }, `📍 ${event.location_name}`) : null,
            event.details ? el("p", {}, event.details) : null,
            carts.length ? el("p", { class: "event-carts" }, carts.flatMap((c, i) =>
              [i ? ", " : "", el("a", { href: cartURL(c) }, c.name)])) : null);
        })))));
  }

  // ---- Start -------------------------------------------------------------

  $("opennow").addEventListener("click", () => { state.openNowOnly = !state.openNowOnly; render(); });
  $("hangry").addEventListener("click", openPicker);
  $("nearme").addEventListener("click", askForLocation);
  $("picker").addEventListener("click", (e) => { if (e.target.hasAttribute("data-close")) closePicker(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("picker").hidden) closePicker(); });
  window.addEventListener("hashchange", () => {
    if (PAGE === "list" && currentRoute().name !== "cart") document.title = "Food carts in Bend, Oregon: map, menus & hours · Bite Bend";
    render();
  });
  // Keep "Open" badges right as the clock moves on.
  // (Only the list: redrawing the map would close an open pin card.)
  setInterval(() => { if (state.loaded && currentRoute().name === "list") renderList(); }, 60000);

  render();
  load();
})();
