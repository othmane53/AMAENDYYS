export interface EditableLineItem {
  lineItemId: string;
  title: string;
  variantTitle: string | null;
  orderedQuantity: number;
  eligibleQuantity: number;
  unitPriceFormatted?: string;
}

export interface ExistingRequestedEdit {
  id: string;
  status: string;
  requestedAt: string;
  removals: Array<{
    lineItemId: string;
    title: string;
    variantTitle: string | null;
    quantity: number;
  }>;
}

export type SelectionMap = Record<string, number>;

/**
 * Clamps a requested removal quantity to [1, maxEligible].
 */
export function clampRemovalQuantity(qty: number, maxEligible: number): number {
  if (!Number.isFinite(qty) || maxEligible <= 0) return 0;
  const intQty = Math.floor(qty);
  if (intQty < 1) return 1;
  if (intQty > maxEligible) return maxEligible;
  return intQty;
}

/**
 * Adds or updates an item in the selection map, ensuring it does not exceed
 * the eligible quantity.
 */
export function setSelectionQuantity(
  current: SelectionMap,
  item: EditableLineItem,
  quantity: number,
): SelectionMap {
  if (item.eligibleQuantity <= 0 || quantity <= 0) {
    const next = { ...current };
    delete next[item.lineItemId];
    return next;
  }
  const clamped = clampRemovalQuantity(quantity, item.eligibleQuantity);
  return {
    ...current,
    [item.lineItemId]: clamped,
  };
}

/**
 * Removes an item from the customer's selection.
 */
export function removeSelectionItem(
  current: SelectionMap,
  lineItemId: string,
): SelectionMap {
  const next = { ...current };
  delete next[lineItemId];
  return next;
}

/**
 * Validates that the selection is non-empty and all quantities are valid
 * against the current eligible items.
 */
export function validateSelection(
  selection: SelectionMap,
  eligibleItems: EditableLineItem[],
): { valid: boolean; error?: string; removals: Array<{ lineItemId: string; quantity: number }> } {
  const eligibleById = new Map(eligibleItems.map((i) => [i.lineItemId, i]));
  const removals: Array<{ lineItemId: string; quantity: number }> = [];

  for (const [lineItemId, qty] of Object.entries(selection)) {
    const item = eligibleById.get(lineItemId);
    if (!item) {
      return {
        valid: false,
        error: "One or more selected items are no longer eligible for amendment.",
        removals: [],
      };
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > item.eligibleQuantity) {
      return {
        valid: false,
        error: `Invalid quantity selected for ${item.title}. Maximum eligible is ${item.eligibleQuantity}.`,
        removals: [],
      };
    }
    removals.push({ lineItemId, quantity: qty });
  }

  if (removals.length === 0) {
    return {
      valid: false,
      error: "Please select at least one item to remove before submitting.",
      removals: [],
    };
  }

  return { valid: true, removals };
}

/**
 * Generates a deterministic or unique idempotency key for @idempotent.
 */
export function createIdempotencyKey(orderId: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `amend-${orderId.replace(/[^a-zA-Z0-9]/g, "")}-${rand}`;
}
