"use strict";

(() => {
  const base = "hydrology/";
  const STAGE_COLOR = "#008aaf";
  const OUTLET_COLOR = "#176a4c";

  class GhatHydrology {
    constructor(map, controls) {
      this.caption = document.getElementById("map-hydrology-status");
      this.credits = document.getElementById("map-hydrology-credits");
      for (const [name, z] of [["ghatSlopes", 340], ["ghatCatchment", 350], ["ghatDrainage", 375]]) {
        const pane = map.createPane(name);
        pane.style.zIndex = String(z);
        pane.style.pointerEvents = "none";
      }
      this.groups = {
        catchment: L.layerGroup().addTo(map),
        drainage: L.layerGroup().addTo(map),
        slopes: L.layerGroup(),
        stage: L.layerGroup().addTo(map)
      };
      for (const [key, name] of [
        ["catchment", "Terrain catchment + outlet"],
        ["drainage", "Terrain drainage paths"],
        ["slopes", "Steep terrain ≥30°"],
        ["stage", "Observed river stage"]
      ]) {
        controls.addOverlay(this.groups[key], name);
      }
      this.layers = fetch(base + "layers.json", { cache: "no-cache" })
        .then(response => {
          if (!response.ok) throw new Error("Hydrology data unavailable");
          return response.json();
        })
        .catch(error => {
          console.warn(error);
          return null;
        });
    }

    async show(eventId) {
      const version = Symbol();
      this.pending = version;
      Object.values(this.groups).forEach(group => group.clearLayers());
      const data = await this.layers;
      if (version !== this.pending) return;
      const current = data && data.events[eventId];
      if (!current) {
        this.caption.textContent = data ? "Hydrology layers are unavailable for this event." : "Hydrology layers could not be loaded.";
        return;
      }
      this.addTerrain(current);
      this.addStage(current.stage);
      const area = current.edge_limited
        ? "Candidate catchment near crop boundary (" + current.catchment_km2 + " km² within the crop)"
        : "Candidate terrain catchment " + current.catchment_km2 + " km²";
      this.caption.textContent = area + " on a " + current.grid_m + " m grid. " +
        (current.stage.length ? "Select the cyan marker for observed river levels." : "Local river stage observations are pending for this event.");
      this.credits.textContent = "";
      this.credits.append(data.credits.dem + ". ", this.link("DEM licence", data.credits.licence),
        ". " + data.credits.liability + ". ", this.link("Kerala SW stage source", data.credits.stage), ".");
    }

    addTerrain(current) {
      L.imageOverlay(base + current.catchment, current.bounds, { pane: "ghatCatchment", interactive: false })
        .addTo(this.groups.catchment);
      L.imageOverlay(base + current.slopes, current.bounds, { pane: "ghatSlopes", interactive: false })
        .addTo(this.groups.slopes);
      L.circleMarker(current.outlet, {
        radius: 6, weight: 2, color: "#fff", fillColor: OUTLET_COLOR, fillOpacity: 1
      }).bindTooltip("Candidate DEM outlet · " + current.outlet_snap_m + " m from the event marker")
        .addTo(this.groups.catchment);
      current.drainage.forEach((segments, index) => {
        L.polyline(segments, {
          pane: "ghatDrainage", interactive: false,
          color: ["#6794ac", "#397295", "#235575"][index],
          weight: [0.85, 1.5, 2.4][index], opacity: .9
        }).addTo(this.groups.drainage);
      });
    }

    addStage(stations) {
      for (const station of stations) {
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = station.name + " · " + station.river;
        const description = document.createElement("p");
        description.textContent = station.count + " readings. Peak " + station.peak_m + " m at " +
          station.peak_at.replace("T", " ") + " (archive clock). Gauge datum and timezone are unconfirmed.";
        popup.append(title, description, this.link("Station source", station.source),
          " · ", this.link("Basin report", station.profile), " · ",
          this.link("Event CSV", base + station.sample));
        L.circleMarker([station.latitude, station.longitude], {
          radius: 8, weight: 3, color: STAGE_COLOR, fillColor: "#eefaff", fillOpacity: 1
        }).bindTooltip(station.name + " observed river stage", { direction: "top" })
          .bindPopup(popup)
          .addTo(this.groups.stage);
      }
    }

    link(label, url) {
      const a = document.createElement("a");
      a.href = url;
      a.textContent = label;
      if (url.startsWith("https://")) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      return a;
    }
  }

  window.GhatHydrology = GhatHydrology;
})();
