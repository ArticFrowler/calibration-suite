/**
 * Field rules in one place (C2), so forms and a later import (G1c) check exactly the same things.
 * Each function returns errors keyed by field; an empty object means valid.
 */

export type FieldErrors = Record<string, string>;

export interface AssetFormValues {
  id: string;
  name: string;
  model: string;
  intervalMonths: number;
  resolutionValue: string;
  resolutionUnit: string;
}

export function validateAsset(values: AssetFormValues, existingIds: string[], editingId?: string): FieldErrors {
  const errors: FieldErrors = {};
  const id = values.id.trim();
  if (!id) errors.id = "Asset ID is required.";
  else if (
    existingIds.some((e) => e.toLowerCase() === id.toLowerCase() && e !== editingId)
  ) {
    errors.id = `Asset ID ${id} is already in use.`;
  }
  if (!values.name.trim()) errors.name = "Name is required.";
  if (!values.model.trim()) errors.model = "Model is required.";
  if (!Number.isInteger(values.intervalMonths) || values.intervalMonths < 1 || values.intervalMonths > 240) {
    errors.intervalMonths = "Interval must be a whole number of months (1–240).";
  }
  const rv = values.resolutionValue.trim();
  if (rv) {
    const n = Number(rv);
    if (!Number.isFinite(n) || n <= 0) errors.resolution = "Resolution must be a positive number.";
    else if (!values.resolutionUnit.trim()) errors.resolution = "Resolution needs a unit.";
  }
  return errors;
}
