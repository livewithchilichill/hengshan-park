import { readFileSync } from 'node:fs';
import { geoContains } from 'd3-geo';
import { feature } from 'topojson-client';
import { describe, expect, it } from 'vitest';
import { createEqualEarthProjection, createWorldCopyProjection, equalEarthHorizontalFactor } from './map-geometry';
import { continentLabels, oceanLabels } from './map-labels';

const topology = JSON.parse(readFileSync(new URL('../../../node_modules/world-atlas/land-110m.json', import.meta.url), 'utf8'));
const land = feature(topology, topology.objects.land);
const size = { width: 1280, height: 720 };

describe('geographic region label anchors', () => {
  for (const label of continentLabels) {
    it(`${label.name} is anchored on land`, () => {
      expect(geoContains(land, label.coordinate)).toBe(true);
    });
  }

  for (const label of oceanLabels) {
    it(`${label.name} is anchored in open water`, () => {
      expect(geoContains(land, label.coordinate)).toBe(false);
    });
  }

  it('keeps Atlantic clear of both American labels in world and China-centered views', () => {
    const atlantic = oceanLabels.find(label => label.name === 'ATLANTIC')!;
    const americas = continentLabels.filter(label => label.name.endsWith('AMERICA'));
    for (const longitude of [0, 115.358335, 179, -179]) {
      const projection = createEqualEarthProjection(size, longitude);
      for (const copy of [-1, 0, 1]) {
        const project = createWorldCopyProjection(projection, copy);
        const ocean = project(atlantic.coordinate)!;
        for (const label of americas) {
          const continent = project(label.coordinate)!;
          expect(Math.abs(ocean[1] - continent[1])).toBeGreaterThan(30);
        }
      }
    }
  });

  it('tracks each latitude-dependent world copy and reverses back to the same geographic anchor', () => {
    for (const longitude of [0, 115.358335, 179, -179]) {
      const base = createEqualEarthProjection(size, longitude);
      for (const label of [...continentLabels, ...oceanLabels]) {
        const point = base(label.coordinate)!;
        for (const copy of [-1, 0, 1]) {
          const project = createWorldCopyProjection(base, copy);
          const next = project(label.coordinate)!;
          expect(next[0] - point[0]).toBeCloseTo(copy * 2 * Math.PI * base.scale() * equalEarthHorizontalFactor(label.coordinate[1]));
          expect(next[1]).toBeCloseTo(point[1]);
          const restored = project.invert!(next)!;
          expect(restored[0]).toBeCloseTo(label.coordinate[0]);
          expect(restored[1]).toBeCloseTo(label.coordinate[1]);
        }
      }
    }
  });
});
