// Order status flow, funnel counts and real-order profit. Pure functions.
export const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned', 'rto'] as const;
export const PAYMENT_STATUSES = ['unpaid', 'collected', 'refunded', 'partially_refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type CostType = 'delivery' | 'rto' | 'return_shipping' | 'cod_fee' | 'gateway_fee' | 'other' | 'packaging' | 'refund_provision';
export const COST_TYPES: CostType[] = ['delivery', 'rto', 'return_shipping', 'cod_fee', 'gateway_fee', 'packaging', 'refund_provision', 'other'];

export interface OrderItem { product_id: string | null; product_name: string; quantity: number; unit_price: number; unit_cost: number }
export interface Order {
  id: string; order_ref: string; order_date: string; customer_ref: string | null; customer_id?: string | null; campaign_id: string | null;
  discount: number; shipping_charged: number; status: OrderStatus; payment_status: PaymentStatus; refund_amount: number;
  items: OrderItem[]; costs: Partial<Record<CostType, number>> & Record<string, number | undefined>;   // extra_* store costs are summed into 'other'
}
export const itemsTotal = (o: Pick<Order, 'items'>) => o.items.reduce((s, i) => s + i.quantity * i.unit_price, 0);
export const costTotal = (o: Pick<Order, 'costs'>) => Object.values(o.costs).reduce<number>((s, v) => s + (v ?? 0), 0);

/** A successful sale = delivered AND money collected (fully, or partially refunded later). Nothing else counts as revenue. */
export const isSale = (o: Pick<Order, 'status' | 'payment_status'>) =>
  o.status === 'delivered' && (o.payment_status === 'collected' || o.payment_status === 'partially_refunded');

export function funnel(orders: Pick<Order, 'status' | 'payment_status'>[]) {
  const c = (f: (o: Pick<Order, 'status' | 'payment_status'>) => boolean) => orders.filter(f).length;
  return {
    placed: orders.length,
    confirmed: c((o) => o.status !== 'pending' && o.status !== 'cancelled'),
    shipped: c((o) => ['shipped', 'delivered', 'returned', 'rto'].includes(o.status)),
    delivered: c((o) => o.status === 'delivered' || o.status === 'returned'),
    collected: c(isSale),
    cancelled: c((o) => o.status === 'cancelled'),
    returned: c((o) => o.status === 'returned'),
    rto: c((o) => o.status === 'rto'),
    pending: c((o) => o.status === 'pending'),
  };
}

const KNOWN_COSTS = ['delivery', 'rto', 'return_shipping', 'cod_fee', 'gateway_fee', 'packaging', 'refund_provision'];
export interface ProfitOptions { countShipping: boolean; writeOffReturnedCost: boolean }
export interface Profit {
  orders: number; sales: number; gross: number; discounts: number; refunds: number; netCollected: number; shippingRevenue: number;
  productCosts: number; delivery: number; codFee: number; gatewayFee: number; rto: number; returnShipping: number; packaging: number; refundProvision: number; other: number;
  nonProductCosts: number; revenueBase: number; contribution: number; adSpend: number; netProfit: number; netMarginPct: number | null;
}
/**
 * Revenue, discounts, refunds and product cost count ONLY for successful sales.
 * Courier / RTO / return / fee costs count for every order they were entered on (they were really incurred).
 * Product cost of returned/RTO orders is excluded (stock assumed restocked) unless writeOffReturnedCost is set.
 */
export function profit(orders: Order[], opt: ProfitOptions, adSpend: number): Profit {
  const p: Profit = { orders: orders.length, sales: 0, gross: 0, discounts: 0, refunds: 0, netCollected: 0, shippingRevenue: 0, productCosts: 0, delivery: 0, codFee: 0, gatewayFee: 0, rto: 0, returnShipping: 0, packaging: 0, refundProvision: 0, other: 0, nonProductCosts: 0, revenueBase: 0, contribution: 0, adSpend, netProfit: 0, netMarginPct: null };
  for (const o of orders) {
    const unitCosts = o.items.reduce((s, i) => s + i.quantity * i.unit_cost, 0);
    if (isSale(o)) {
      p.sales++; p.gross += itemsTotal(o); p.discounts += o.discount; p.refunds += o.refund_amount;
      if (opt.countShipping) p.shippingRevenue += o.shipping_charged;
      p.productCosts += unitCosts;
    } else if (opt.writeOffReturnedCost && (o.status === 'returned' || o.status === 'rto')) p.productCosts += unitCosts;
    p.delivery += o.costs.delivery ?? 0; p.codFee += o.costs.cod_fee ?? 0; p.gatewayFee += o.costs.gateway_fee ?? 0;
    p.rto += o.costs.rto ?? 0; p.returnShipping += o.costs.return_shipping ?? 0;
    p.packaging += o.costs.packaging ?? 0; p.refundProvision += o.costs.refund_provision ?? 0;
    // anything else (the user's own extra_* store costs and 'other') is summed into 'other' so no recorded cost is ever dropped
    p.other += Object.entries(o.costs).reduce((s, [k, v]) => (KNOWN_COSTS.includes(k) ? s : s + (v ?? 0)), 0);
  }
  p.netCollected = p.gross - p.discounts - p.refunds;
  p.nonProductCosts = p.delivery + p.codFee + p.gatewayFee + p.rto + p.returnShipping + p.packaging + p.refundProvision + p.other;
  p.revenueBase = p.netCollected + p.shippingRevenue;
  p.contribution = p.revenueBase - p.productCosts - p.nonProductCosts;
  p.netProfit = p.contribution - adSpend;
  p.netMarginPct = p.revenueBase === 0 ? null : (p.netProfit / p.revenueBase) * 100;
  return p;
}

export function orderWarnings(o: Order): string[] {
  const w: string[] = [];
  const net = itemsTotal(o) - o.discount;
  if (o.discount > itemsTotal(o)) w.push('Discount is larger than the items total.');
  if (isSale(o) && o.refund_amount > net) w.push('Refund is larger than the order revenue.');
  if (o.status === 'delivered' && o.payment_status === 'unpaid') w.push('Delivered but not collected: this is not counted as a sale until payment is collected.');
  if (o.status === 'cancelled' && o.payment_status === 'collected') w.push('Cancelled but marked collected: check the payment status.');
  if ((o.status === 'returned' || o.status === 'rto') && o.payment_status === 'collected') w.push('Returned / RTO but marked collected: if money was refunded, set payment to refunded.');
  if (o.refund_amount > 0 && !isSale(o)) w.push('A refund on an order that is not a counted sale is ignored in profit (its revenue was never counted).');
  return w;
}

/** Per-unit product cost snapshot: sourcing + packaging + insert at the given unit price (other costs are entered per order). */
export function productUnitCost(costs: { cost_key: string; basis: string; value: number }[], unitPrice: number): number {
  return costs.filter((c) => ['sourcing', 'packaging', 'insert'].includes(c.cost_key))
    .reduce((s, c) => s + (c.basis === 'fixed' ? c.value : unitPrice * c.value / 100), 0);
}
