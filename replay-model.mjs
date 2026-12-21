export const defaults = {
  capacity: 100, initialWetness: 50, drainage: 48, routing: 12,
  slope: 30, soilDepth: 1, cohesion: 2, friction: 32,
};

const bounds = {
  capacity: [1, 1000], initialWetness: [0, 100], drainage: [1, 720], routing: [1, 720],
  slope: [1, 75], soilDepth: [0.1, 10], cohesion: [0, 50], friction: [5, 60],
};
const radians = value => value * Math.PI / 180;

export function replay(steps, hours, settings = defaults) {
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("Rainfall interval must be positive.");
  for (const [key, [low, high]] of Object.entries(bounds)) {
    const value = settings[key];
    if (!Number.isFinite(value) || value < low || value > high) {
      throw new Error(key + " must be between " + low + " and " + high + ".");
    }
  }
  let wet = settings.capacity * settings.initialWetness / 100;
  let stored = 0;
  const soilRelease = -Math.expm1(-hours / settings.drainage);
  const surfaceRelease = -Math.expm1(-hours / settings.routing);
  const angle = radians(settings.slope);
  const friction = Math.tan(radians(settings.friction));
  const depth = settings.soilDepth;
  const gamma = 18;
  const weight = gamma * depth;
  const shear = weight * Math.sin(angle) * Math.cos(angle);
  return steps.map(step => {
    const rain = step.rain_mm;
    if (!Number.isFinite(rain) || rain < 0) throw new Error("Rainfall must be finite and non-negative.");
    const drainage = wet * soilRelease;
    wet -= drainage;
    const infiltration = Math.max(0, Math.min(rain, settings.capacity - wet));
    wet += infiltration;
    const excess = rain - infiltration;
    stored += excess;
    const routed = stored * surfaceRelease;
    stored -= routed;
    const wetness = wet / settings.capacity;
    const normal = (weight - 9.81 * wetness * depth) * Math.cos(angle) ** 2;
    const factor = (settings.cohesion + normal * friction) / shear;
    return { ...step, drainage, excess, routed, stored, soil: wet, wetness, factor };
  });
}

export function fromRadarCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (lines.length < 3 || lines.length > 10001) {
    throw new Error("Provide 2–10,000 consecutive intervals.");
  }
  if (lines[0].split(",").map(part => part.trim()).join(",") !== "valid_time_utc,rain_mm") {
    throw new Error("Use exactly two columns: valid_time_utc,rain_mm.");
  }
  const rows = lines.slice(1).map((line, index) => {
    const fields = line.split(",").map(part => part.trim());
    const [time, rawRain] = fields;
    const rain_mm = Number(rawRain);
    if (fields.length !== 2 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(time) ||
        !Number.isFinite(Date.parse(time)) || !rawRain || !Number.isFinite(rain_mm) || rain_mm < 0) {
      throw new Error("Invalid UTC time or rainfall on row " + (index + 2) + ".");
    }
    const stamp = new Date(time).toISOString();
    if (stamp.slice(0, 16) !== time.slice(0, 16)) throw new Error("Invalid date on row " + (index + 2) + ".");
    return { time: stamp.replace(".000Z", "Z"), rain_mm };
  });
  const interval = Date.parse(rows[1].time) - Date.parse(rows[0].time);
  if (interval <= 0 || rows.some((row, i) => i && Date.parse(row.time) - Date.parse(rows[i - 1].time) !== interval)) {
    throw new Error("Intervals must be ordered, unique and equally spaced. Supply explicit documented dry periods.");
  }
  return { rows, hours: interval / 3600000 };
}
