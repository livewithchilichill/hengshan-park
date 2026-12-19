export interface MapRegionLabel {
  name: string;
  coordinate: [number, number];
}

// Geographic anchors, not screen offsets: every world copy uses the same projection as its land.
export const continentLabels: MapRegionLabel[] = [
  { name: 'NORTH AMERICA', coordinate: [-104, 43] },
  { name: 'SOUTH AMERICA', coordinate: [-63, -15] },
  { name: 'EUROPE', coordinate: [22, 53] },
  { name: 'AFRICA', coordinate: [20, 3] },
  { name: 'ASIA', coordinate: [89, 45] },
  { name: 'OCEANIA', coordinate: [137, -25] },
];

export const oceanLabels: MapRegionLabel[] = [
  { name: 'ATLANTIC', coordinate: [-35, 24] },
  { name: 'INDIAN', coordinate: [78, -22] },
  { name: 'PACIFIC', coordinate: [-146, -6] },
];
