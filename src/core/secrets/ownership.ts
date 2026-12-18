type Ownership = { discoverable: boolean; forProgram?: true; consumer?: string };

export function hasConflictingOwnership(entry: Ownership): boolean {
  return entry.forProgram === true && entry.consumer !== undefined;
}

export function isProgramKey(entry: Ownership): boolean {
  return !entry.discoverable && entry.forProgram === true && entry.consumer === undefined;
}
