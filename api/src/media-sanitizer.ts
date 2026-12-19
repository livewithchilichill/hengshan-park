// Shared pure image sanitizer now lives in edge-core so both Workers reuse the
// same implementation without a reverse domain import.
export * from '@lwcc/edge-core/media-sanitizer';
