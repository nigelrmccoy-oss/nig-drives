export async function fetchOsmRoute(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  via?: { lat: number; lon: number }[]
): Promise<{ points: { lat: number; lon: number }[]; instructions: { pointIndex: number; message: string }[]; lengthM: number; timeS: number } | null> {
  // Determine router URL
  const routerUrl = new URLSearchParams(window.location.search).get('router') || localStorage.getItem('nig-drives.routerUrl');
  const baseUrl = routerUrl?.startsWith('public') ? undefined : 'http://127.0.0.1:8002/route';
  const url = routerUrl ? routerUrl : baseUrl;

  if (!url) return null;

  // Build request payload
  const waypoints = [from, ...(via || []), to];
  const payload = {
    locations: waypoints.map((p, i) => ({
      lat: p.lat,
      lon: p.lon,
      type: i === 0 ? 'break' : i === waypoints.length - 1 ? 'break' : 'via'
    })),
    costing: 'auto',
    directions_options: {
      units: 'kilometers',
      language: 'en-US'
    }
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) return null;

    const data = await response.json();

    // Decode polyline6 shape
    const points = decodePolyline6(data.trip.legs[0].shape);
    const lengthM = data.trip.legs[0].summary.length;
    const timeS = data.trip.legs[0].summary.time;

    // Map Valhalla maneuvers to instructions
    const instructions: { pointIndex: number; message: string }[] = [];
    let currentIndex = 0;

    for (const maneuver of data.trip.legs[0].maneuvers) {
      // Find the point index for this maneuver
      const maneuverPoint = {
        lat: maneuver.location[1],
        lon: maneuver.location[0]
      };

      // Find the closest point in the decoded shape
      let closestDist = Infinity;
      let closestIndex = 0;

      for (let i = 0; i < points.length; i++) {
        const dist = haversine(points[i].lat, points[i].lon, maneuverPoint.lat, maneuverPoint.lon);
        if (dist < closestDist) {
          closestDist = dist;
          closestIndex = i;
        }
      }

      currentIndex = closestIndex;

      // Map Valhalla maneuver type to instruction text
      let message = '';
      if (maneuver.type === 'start') {
        message = 'Start';
      } else if (maneuver.type === 'destination') {
        message = 'Arrive at destination';
      } else if (maneuver.type === 'turn') {
        message = `Turn ${maneuver.exit ? 'right' : 'left'} onto ${maneuver.begin_street_name}`;
      } else if (maneuver.type === 'merge') {
        message = `Merge onto ${maneuver.begin_street_name}`;
      } else if (maneuver.type === 'ramp' || maneuver.type === 'on ramp' || maneuver.type === 'off ramp') {
        message = `Take ramp toward ${maneuver.begin_street_name}`;
      } else if (maneuver.type === 'roundabout') {
        message = `Enter roundabout, take exit ${maneuver.exit ? maneuver.exit : '1'}`;
      } else if (maneuver.type === 'rotary') {
        message = `Enter rotary, take exit ${maneuver.exit ? maneuver.exit : '1'}`;
      } else if (maneuver.type === 'notification') {
        message = maneuver.instruction;
      }

      if (message) {
        instructions.push({
          pointIndex: currentIndex,
          message
        });
        currentIndex++;
      }
    }

    return {
      points,
      instructions,
      lengthM,
      timeS
    };
  } catch (error) {
    return null;
  }
}

// Polyline6 decoder
function decodePolyline6(encoded: string): { lat: number; lon: number }[] {
  let index = 0;
  let lat = 0;
  let lon = 0;
  const points: { lat: number; lon: number }[] = [];

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b = 0;

    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);

    const deltaLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;

    do {
      const b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);

    const deltaLon = result & 1 ? ~(result >> 1) : result >> 1;
    lon += deltaLon;

    points.push({
      lat: lat / 1e5,
      lon: lon / 1e5
    });
  }

  return points;
}

// Haversine distance helper
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // Earth radius in meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
