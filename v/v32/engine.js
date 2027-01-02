// Which calculation the temperatures, the comfort and the bill of the page come from: EnergyPlus when the analysis has it, else the quick one.
// Only data in, data out (no page), so that it can be tested alone.  Sun and daylight by the hour are always of the quick calculation.

const AC_BTU = [9000, 12000, 18000, 24000, 30000, 36000, 48000, 60000];      // sizes sold: tools/sim_house.py
const tot = a => a.reduce((x, y) => x + y, 0), r1 = v => Math.round(v * 10) / 10;

/** The figures of the year (data/static.json) become those of EnergyPlus; what was there stays in stat.quick. Returns whether the analysis has them. */
export function useYear(stat) {
  const E = stat.energyplus, by = Object.fromEntries((E?.rooms || []).map(r => [r.room, r])); if (stat.quick) return true;
  const inside = stat.comfort.filter(r => stat.cooling.some(c => c.room === r.room)); if (!inside.length || !inside.every(r => by[r.room])) return false;
  const A = stat.cooling_assumptions, H = A.heating || {}, base = E.scenarios?.[0]; if (!base) return false;
  stat.quick = { comfort: stat.comfort, cooling: stat.cooling, cooling_assumptions: A };
  stat.comfort = stat.comfort.map(r => { const e = by[r.room]; return e ? { ...r, 'comfort80_%': e['ep_comfort80_%'], too_hot_hours: e.ep_too_hot_hours, too_cold_hours: e.ep_too_cold_hours, mean_T: e.ep_mean_T, max_T: e.ep_max_T, min_T: e.ep_min_T } : r; });
  stat.cooling = stat.cooling.map(r => {
    const e = by[r.room], kwh = r.schedule === 'not cooled' ? 0 : e.ep_cool_thermal_kWh / A.COP, fuel = H.enabled ? e.ep_heat_thermal_kWh / H.efficiency : 0;
    return { ...r, cooling_thermal_kWh: e.ep_cool_thermal_kWh, electricity_kWh_year: Math.round(kwh), cost_BRL_year: Math.round(kwh * A.tariff_BRL_per_kWh), kWh_per_m2_year: r1(kwh / r.area_m2), cooling_hours: null, peak_cooling_kW: null, cost_BRL_summer_Dec_Feb: null,
      heating_fuel_kWh_year: Math.round(fuel), heating_cost_year: Math.round(fuel * H.price_per_kWh || 0), heating_kWh_per_m2_year: r1(fuel / r.area_m2), peak_heating_kW: null };
  });
  stat.cooling_assumptions = { ...A, electricity_kWh_year: base.cooling_kWh_year, cost_BRL_year: base.cooling_cost_year, heating: { ...H, fuel_kWh_year: base.heating_kWh_year, cost_year: base.heating_cost_year } };
  stat.upgrades = E.scenarios; return true;
}

// The size of the air conditioner is the larger of the two calculations: a machine too small does not cool, and the peaks of the two differ a lot.
/** The hours (data/energyplus.json): temperature of the rooms, the comfort band, and what needs the hours of the air conditioner. Only after useYear. */
export function useHours(stat, hourly, E) {
  if (!stat.quick || !E?.rooms || !Object.keys(hourly.rooms).every(r => E.rooms[r]?.T?.length === 8760)) return false;
  hourly.quick = { rooms: { ...hourly.rooms } }; for (const r of Object.keys(hourly.rooms)) hourly.rooms[r] = E.rooms[r].T.map(v => v / 100);
  const days = l => Array.from({ length: 8760 }, (_, h) => l[Math.floor(h / 24)] / 100); hourly.lo80 = days(E.lo); hourly.hi80 = days(E.hi);
  const tariff = stat.cooling_assumptions.tariff_BRL_per_kWh, summer = stat.site.south ? [11, 0, 1] : [5, 6, 7];
  for (const c of stat.cooling) {
    const { cool, heat } = E.rooms[c.room]; if (heat) c.peak_heating_kW = heat.peak_kW; if (!cool) { if (c.schedule !== 'not cooled') Object.assign(c, { cooling_hours: 0, peak_cooling_kW: 0, cost_BRL_summer_Dec_Feb: 0 }); continue; }
    Object.assign(c, { cooling_hours: cool.hours, peak_cooling_kW: cool.peak_kW, suggested_AC_BTU_h: Math.max(c.suggested_AC_BTU_h || 0, AC_BTU.find(s => s >= cool.peak_kW * 3412 * 1.1) ?? AC_BTU[AC_BTU.length - 1]), cost_BRL_summer_Dec_Feb: Math.round(tot(summer.map(m => cool.month[m])) * tariff) });
  }
  return stat.hours = true;
}
/** Hours too cold in the year of every room, by calculation: {fast: {room: h}, energyplus: {room: h}}. For the comparison of two versions, which needs the same one on both sides. */
export function coldHours(stat) {
  const rows = l => Object.fromEntries((l || []).filter(r => Number.isFinite(+r.too_cold_hours)).map(r => [r.room, +r.too_cold_hours])), fast = rows((stat.quick || stat).comfort);
  const ep = (stat.energyplus?.rooms || []).filter(r => Number.isFinite(r.ep_too_cold_hours)); return ep.length ? { fast, energyplus: Object.fromEntries(ep.map(r => [r.room, r.ep_too_cold_hours])) } : { fast };
}
