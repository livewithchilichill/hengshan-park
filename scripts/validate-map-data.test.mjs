import { test } from 'node:test'
import { acceptedBoundaryCollection, assertDerivedOnlyContract } from './validate-map-data.mjs'

test('derived-only skips the local EPS and still validates the derived GeoJSON', async () => {
  await assertDerivedOnlyContract(acceptedBoundaryCollection())
})
