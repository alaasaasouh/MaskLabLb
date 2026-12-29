/* Pure cart and pricing functions, shared by the browser and Node checks. */
(function (root) {
  const config = root.MASKLAB || require('./products.js');
  const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: config.product.currency, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(cents / 100);
  const savingsLabel = 'Free-mask savings';
  function sanitizeCart(value) {
    if (!Array.isArray(value)) return [];
    const quantities = new Map();
    value.forEach(item => {
      if (!item || !config.designs.some(d => d.id === item.id && d.available !== false) || !Number.isSafeInteger(item.quantity) || item.quantity < 1) return;
      quantities.set(item.id, Math.min(99, (quantities.get(item.id) || 0) + item.quantity));
    });
    return [...quantities].map(([id, quantity]) => ({ id, quantity }));
  }
  function freeAllowance(cart) {
    const paid = sanitizeCart(cart).reduce((sum, item) => sum + item.quantity, 0);
    return Math.floor(paid / 3) * 2 + (paid % 3 === 2 ? 1 : 0);
  }
  function validateFreeCart(cart, freeCart = [], complete = false) {
    if (!Array.isArray(freeCart)) throw new Error('Check your free mask selections.');
    const items = sanitizeCart(freeCart);
    if (JSON.stringify(items) !== JSON.stringify(freeCart)) throw new Error('Check your free mask designs and quantities.');
    const count = items.reduce((sum, item) => sum + item.quantity, 0);
    const allowance = freeAllowance(cart);
    if (count > allowance || (complete && count !== allowance)) throw new Error(`Choose ${allowance} free ${allowance === 1 ? 'mask' : 'masks'} at checkout.`);
    return items;
  }
  function priceCart(cart, freeCart = []) {
    const items = sanitizeCart(cart);
    const gifts = validateFreeCart(items, freeCart);
    const paidQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
    const freeQuantity = gifts.reduce((sum, item) => sum + item.quantity, 0);
    const quantity = paidQuantity + freeQuantity;
    const subtotal = quantity * config.product.unitPrice;
    const total = paidQuantity * config.product.unitPrice;
    const delivery = paidQuantity && total <= config.pricing.freeDeliveryAbove ? config.pricing.deliveryFee : 0;
    return { quantity, paidQuantity, freeQuantity, freeAllowance: freeAllowance(items), subtotal, total, delivery, grandTotal: total + delivery, savings: subtotal - total, needsQuote: false };
  }
  function pricedItems(cart, freeCart = []) {
    const items = sanitizeCart(cart);
    const gifts = validateFreeCart(items, freeCart);
    return [...items.map(item => ({ ...item, total: item.quantity * config.product.unitPrice })),
      ...gifts.map(item => ({ ...item, total: 0, free: true }))];
  }
  function unitRate() { return money(config.product.unitPrice); }
  function buildMessage(cart, customer, freeCart = []) {
    const items = sanitizeCart(cart);
    if (!items.length) throw new Error('Add a mask before preparing your order.');
    validateFreeCart(items, freeCart, true);
    const price = priceCart(items, freeCart);
    const lines = ['*NEW MASKLAB WEBSITE ORDER*', '', 'Hello MASKLAB! I would like to place the following order:', '', '*ORDER DETAILS*'];
    pricedItems(items, freeCart).forEach(item => {
      const design = config.designs.find(d => d.id === item.id);
      lines.push(`${design.name} × ${item.quantity}`, `${item.free ? "FREE MASK" : "Price per mask: " + unitRate()} | Item total: ${money(item.total)}`, '');
    });
    lines.push('*ORDER SUMMARY*', `Paid masks: ${price.paidQuantity}`, `Free masks: ${price.freeQuantity}`, `Total masks: ${price.quantity}`, `Subtotal before savings: ${money(price.subtotal)}`,
      `${savingsLabel}: ${money(price.savings)}`,
      `Merchandise total: ${money(price.total)}`,
      `Delivery fee: ${money(price.delivery)}`, `Order total: ${money(price.grandTotal)}`, '', '*CUSTOMER DETAILS*',
      `Name: ${customer.name.trim()}`, `Phone: ${customer.phone.trim()}`, `City / area: ${customer.area.trim()}`, `Delivery address: ${customer.address.trim()}`);
    if (customer.email?.trim()) lines.push(`Email: ${customer.email.trim()}`);
    lines.push('Payment: Cash on delivery (unpaid)');
    if (customer.building?.trim()) lines.push(`Building / apartment: ${customer.building.trim()}`);
    if (customer.notes?.trim()) lines.push(`Notes: ${customer.notes.trim()}`);
    lines.push('', 'Please confirm availability and delivery. Thank you!');
    return lines.join('\n');
  }
  const api = { freeAllowance, validateFreeCart, pricedItems, unitRate, money, savingsLabel, sanitizeCart, priceCart, buildMessage };
  root.MasklabCommerce = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
