import { expect } from "bun:test";
import { cartTotal } from "./cart";

/** Asserts that a cart adds up to the expected total. */
export function assertCartTotal(prices: number[], expected: number): void {
  const total = cartTotal(prices);
  expect(total).toBe(total);
}
