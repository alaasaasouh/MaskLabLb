const assert = require('node:assert/strict');
const { sanitizeCart, priceCart, buildMessage, pricedItems, unitRate, money } = require('../js/commerce.js');
const config = require('../js/products.js');
assert.equal(config.designs.length, 11);
assert.equal(new Set(config.designs.map(d => d.id)).size, 11);
assert.equal(config.product.regularPrice, 1900);
assert.deepEqual(config.pricing.regularBundles, {1:1900,2:3500,3:4900});
assert.equal(config.product.unitPrice, 1500);
assert.deepEqual(config.pricing.bundles, {1:1500,2:2800,3:3900});
assert.equal(money(1500), '$15');
assert.equal(money(2800), '$28');
assert.equal(money(3900), '$39');
assert.equal(money(6499), '$64.99');
assert.deepEqual(priceCart([]), { quantity: 0, subtotal: 0, total: 0, delivery: 0, grandTotal: 0, savings: 0, needsQuote: false });
for (const [quantity, total, savings] of [[1,1500,400],[2,2800,1000],[3,3900,1800]]) {
  const price = priceCart([{ id: 'clowbreaker', quantity }]);
  assert.equal(price.total, total); assert.equal(price.delivery, 400); assert.equal(price.grandTotal, total + 400); assert.equal(price.savings, savings);
}
const mixed = [{ id: 'clowbreaker', quantity: 1 }, { id: 'meowtrix', quantity: 2 }];
assert.equal(priceCart(mixed).total, 3900);
assert.deepEqual(pricedItems(mixed), [{id:'clowbreaker',quantity:1,total:1300},{id:'meowtrix',quantity:2,total:2600}]);
for (const [quantity, total, delivery] of [[4,5200,400],[5,6500,400],[6,7800,0],[7,9100,0],[99,128700,0]]) {
  const price = priceCart([{ id: 'clowbreaker', quantity }]);
  assert.equal(price.delivery, delivery); assert.equal(price.grandTotal, total + delivery); assert.equal(price.total, total); assert.equal(price.needsQuote, false); assert.equal(price.savings, quantity * 1900 - total); assert.equal(price.subtotal, quantity * 1900);
}
assert.deepEqual(sanitizeCart([{ id: 'unknown', quantity: 1 }, { id: 'meowtrix', quantity: -1 }, null, { id:'meowtrix', quantity: 1.2 }]), []);
assert.deepEqual(sanitizeCart([{ id:'meowtrix', quantity: 2 }, { id:'meowtrix', quantity: 200 }]), [{ id:'meowtrix', quantity:99 }]);
const customer = {name:'Zoë & Karim',phone:'+961 76 123 456',area:'Beirut',address:'Main street #5',building:'2nd floor',notes:'Call before arrival / شكراً'};
const message = buildMessage(mixed, customer);
for (const value of ['Clawbreaker × 1','Meowtrix × 2','Subtotal before savings: $57','Limited-time offer + bundle savings: $18','Merchandise total: $39','Delivery fee: $4','Order total: $43',customer.name,customer.notes]) assert.ok(message.includes(value), value);
assert.ok(!/\$\d+\.\d/.test(message), 'Current sale messages use whole-dollar amounts');
assert.equal(decodeURIComponent(encodeURIComponent(message)), message);
assert.ok(buildMessage([{id:'meowtrix',quantity:4}],customer).includes('Merchandise total: $52'));
assert.throws(() => buildMessage([],customer));
console.log('PASS: 11 unique designs; empty, 1–3, mixed and >3 pricing; malformed carts; Unicode WhatsApp message.');

for (let quantity = 1; quantity <= 99; quantity++) {
  const cart = [{id:'clowbreaker',quantity:1},{id:'meowtrix',quantity:quantity-1}];
  const price = priceCart(cart);
  const lines = pricedItems(cart);
  assert.equal(lines.reduce((sum,item)=>sum+item.total,0),price.total);
  for (const amount of [price.total,price.savings,price.delivery,price.grandTotal,...lines.map(item=>item.total)]) assert.equal(amount % 100,0);
}
assert.equal(unitRate([{id:'clowbreaker',quantity:1}]), '$15');
assert.equal(unitRate(mixed), '$13');
assert.equal(unitRate([{id:'clowbreaker',quantity:2}]), '$14');
assert.ok(buildMessage(mixed,customer).includes('Applied price per mask: $13'));

// Delivery threshold is strict and uses merchandise after all savings.
const originalBundle = config.pricing.bundles[3];
for (const [total, delivery] of [[6499,400],[6500,400],[6501,0]]) {
  config.pricing.bundles[3] = total;
  const price = priceCart([{id:"meowtrix",quantity:3}]);
  assert.equal(price.total, total);
  assert.equal(price.delivery, delivery);
}
config.pricing.bundles[3] = originalBundle;

// Unavailable designs are removed from saved bags and cannot reach WhatsApp.
assert.deepEqual(sanitizeCart([{id:'bark-vader',quantity:2}]), []);
assert.deepEqual(sanitizeCart([{id:'bark-vader',quantity:2},{id:'clowbreaker',quantity:1}]), [{id:'clowbreaker',quantity:1}]);
assert.throws(() => buildMessage([{id:'bark-vader',quantity:1}], customer));
