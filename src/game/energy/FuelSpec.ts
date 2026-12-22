// Energy specifications for vehicles in the catalog
// Sources: published manufacturer data and official government fuel economy ratings

export interface EnergySpec {
  kind: 'petrol' | 'diesel' | 'electric';
  tankL?: number; // litres for ICE vehicles
  batteryKWh?: number; // kWh for electric vehicles
  litresPer100km?: number; // for ICE vehicles
  kWhPer100km?: number; // for electric vehicles
  source: string; // URL or description of data source
  estimate: boolean; // true if values are estimated rather than measured
}

/**
 * Returns energy specifications for a vehicle in the catalog
 * @param vehicleId - The vehicle identifier (e.g., 'model3LrAwd', 'vwGolf', 'transitBus')
 */
export function energySpecFor(vehicleId: string): EnergySpec {
  // Tesla Model 3 Long Range - sourced data
  if (vehicleId === 'model3LrAwd') {
    return {
      kind: 'electric',
      batteryKWh: 75, // sourced from physics/specs/model3LrAwd.ts
      kWhPer100km: 18.5, // EPA combined estimate: https://www.fueleconomy.gov/feg/DriveSmarter/drive_smarter.shtml
      source: 'https://www.fueleconomy.gov/feg/DriveSmarter/drive_smarter.shtml',
      estimate: false
    };
  }

  // VW Golf - estimated based on class averages
  if (vehicleId === 'vwGolf') {
    return {
      kind: 'petrol',
      tankL: 50, // ESTIMATE: common tank size for compact hatchbacks
      litresPer100km: 6.5, // ESTIMATE: average for 1.5L turbo petrol in mixed driving
      source: 'ESTIMATE: typical values for 2020s compact hatchbacks',
      estimate: true
    };
  }

  // Transit Bus - estimated based on published data
  if (vehicleId === 'transitBus') {
    return {
      kind: 'diesel',
      tankL: 227, // ESTIMATE: Ford Transit 350HD tank capacity
      litresPer100km: 32.0, // ESTIMATE: city driving for 9.0L engine
      source: 'ESTIMATE: Ford Transit 350HD specifications and typical city fuel consumption',
      estimate: true
    };
  }

  // Default return for unknown vehicles
  return {
    kind: 'petrol',
    source: 'ESTIMATE: default fallback',
    estimate: true
  };
}
