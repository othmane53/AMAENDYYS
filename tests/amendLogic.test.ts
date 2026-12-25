import { describe, it, expect } from "vitest";
import {
  clampRemovalQuantity,
  setSelectionQuantity,
  removeSelectionItem,
  validateSelection,
  type EditableLineItem,
} from "../extensions/order-status-amend/src/amendLogic";

const sampleItems: EditableLineItem[] = [
  {
    lineItemId: "gid://shopify/LineItem/101",
    title: "Classic Hoodie",
    variantTitle: "Black / L",
    orderedQuantity: 3,
    eligibleQuantity: 2,
  },
  {
    lineItemId: "gid://shopify/LineItem/102",
    title: "Classic Hoodie",
    variantTitle: "Black / M",
    orderedQuantity: 1,
    eligibleQuantity: 1,
  },
];

describe("Customer Extension amendLogic", () => {
  it("clamps removal quantity within [1, maxEligible]", () => {
    expect(clampRemovalQuantity(0, 2)).toBe(1);
    expect(clampRemovalQuantity(-5, 2)).toBe(1);
    expect(clampRemovalQuantity(5, 2)).toBe(2);
    expect(clampRemovalQuantity(2, 2)).toBe(2);
    expect(clampRemovalQuantity(1, 0)).toBe(0);
  });

  it("sets and removes items from selection safely", () => {
    let sel = setSelectionQuantity({}, sampleItems[0], 5);
    expect(sel["gid://shopify/LineItem/101"]).toBe(2);

    sel = setSelectionQuantity(sel, sampleItems[1], 1);
    expect(sel["gid://shopify/LineItem/102"]).toBe(1);

    sel = removeSelectionItem(sel, "gid://shopify/LineItem/101");
    expect(sel["gid://shopify/LineItem/101"]).toBeUndefined();
    expect(sel["gid://shopify/LineItem/102"]).toBe(1);
  });

  it("rejects empty submissions", () => {
    const res = validateSelection({}, sampleItems);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/select at least one item/i);
  });

  it("rejects quantities exceeding eligibleQuantity", () => {
    const res = validateSelection(
      { "gid://shopify/LineItem/101": 3 },
      sampleItems,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Maximum eligible is 2/i);
  });

  it("rejects items that are no longer eligible", () => {
    const res = validateSelection(
      { "gid://shopify/LineItem/999": 1 },
      sampleItems,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/no longer eligible/i);
  });

  it("returns valid removals payload for valid selection", () => {
    const res = validateSelection(
      { "gid://shopify/LineItem/101": 2, "gid://shopify/LineItem/102": 1 },
      sampleItems,
    );
    expect(res.valid).toBe(true);
    expect(res.removals).toEqual([
      { lineItemId: "gid://shopify/LineItem/101", quantity: 2 },
      { lineItemId: "gid://shopify/LineItem/102", quantity: 1 },
    ]);
  });
});
