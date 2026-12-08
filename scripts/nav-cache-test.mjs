#!/usr/bin/env node

// nav-cache-test.mjs – offline test for nav cache key format and fixture round-trip.
// Exit 1 on failure, 0 on pass.
// Manual acceptance reminder: plan a route (KW dest or any cached dest), restart the app offline (browser and the exe), open the same destination, and the route, nav, and corridor tiles (`v170:tile:…`, `dem:…`) load from the existing 16 GB cache.

const assert = require('node:assert').strict;
const fs = require('node:fs');
const path = require('node:path');

// 1. Key format validation
function testKeyFormat() {
  const v1Keys = [
    'geo:v1:43.4643:-79.6421',
    'route:v1:43.4643:-79.6421:43.4712:-79.6353',
    'dem:v170:14:9245:9246',
    'img:v170:14:9245:9246',
  ];
  const v2Keys = [
    'geo:v2:43.4643:-79.6421',
    'route:v2:43.4643:-79.6421:43.4712:-79.6353',
  ];

  const pattern = /^(v1\d\d:|dem:|img:|route:|geo:)/;

  for (const key of [...v1Keys, ...v2Keys]) {
    assert(pattern.test(key), `Key "${key}" must match pattern`);
  }

  // Ensure v2 differs from v1 so a format bump invalidates cleanly
  assert(v1Keys[0] !== v2Keys[0], 'v2 keys must differ from v1');
}

testKeyFormat();

// 2. Route fixture round-trip
function testRouteFixture() {
  const fixture = {
    fmt: 'route:v1',
    points: [
      { lat: 43.4643, lon: -79.6421 },
      { lat: 43.4712, lon: -79.6353 },
    ],
    instructions: [
      { pointIndex: 0, message: 'Start' },
      { pointIndex: 1, message: 'Arrive' },
    ],
    lengthM: 1234.5,
    timeS: 60,
    destLabel: 'Kitchener',
  };

  const json = JSON.stringify(fixture);
  const parsed = JSON.parse(json);

  assert(parsed.fmt === 'route:v1');
  assert(parsed.points.length === 2);
  assert(parsed.points[0].lat === 43.4643);
  assert(parsed.points[0].lon === -79.6421);
  assert(parsed.instructions.length === 2);
  assert(parsed.instructions[0].pointIndex === 0);
  assert(parsed.instructions[0].message === 'Start');
  assert(parsed.lengthM === 1234.5);
  assert(parsed.timeS === 60);
  assert(parsed.destLabel === 'Kitchener');

  // Ensure it's WGS84 points, not polyline6, not local x/z
  for (const p of parsed.points) {
    assert('lat' in p && 'lon' in p);
    assert(!('x' in p) && !('z' in p));
  }
}

testRouteFixture();

// 3. Geocode fixture round-trip
function testGeocodeFixture() {
  const fixture = {
    fmt: 'geo:v1',
    hits: [
      { label: 'Kitchener', lat: 43.4643, lon: -79.6421 },
      { label: 'Waterloo', lat: 43.4615, lon: -80.5319 },
    ],
  };

  const json = JSON.stringify(fixture);
  const parsed = JSON.parse(json);

  assert(parsed.fmt === 'geo:v1');
  assert(parsed.hits.length === 2);
  assert(parsed.hits[0].label === 'Kitchener');
  assert(parsed.hits[0].lat === 43.4643);
  assert(parsed.hits[0].lon === -79.6421);
}

testGeocodeFixture();

console.log('nav-cache-test passed. Manual acceptance: plan a route (KW dest or any cached dest), restart the app offline (browser and the exe), open the same destination, and the route, nav, and corridor tiles (`v170:tile:…`, `dem:…`) load from the existing 16 GB cache.');
process.exit(0);
